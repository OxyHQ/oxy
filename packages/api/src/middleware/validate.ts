import { type output, type ZodSchema, type ZodTypeAny, ZodError } from 'zod';
import type { Request, Response, NextFunction } from 'express';
import { USERNAME_LOWERCASE_MESSAGE } from '@oxy.so/contracts';
import { BadRequestError } from '../utils/error';
import { UsernameNotLowercaseError } from '../utils/username';
import type { NamedRouteParams } from '../types/routeParams';

interface ValidationSchemas {
  body?: ZodSchema;
  params?: ZodSchema;
  query?: ZodSchema;
}

/** Parse one request value with the API's canonical validation error envelope. */
export function parseValidatedRequestValue<Schema extends ZodTypeAny>(
  schema: Schema,
  value: unknown,
): output<Schema> {
  try {
    return schema.parse(value);
  } catch (error) {
    if (error instanceof ZodError) {
      // A username with a capital is the one refusal that carries its own error code
      // (`USERNAME_NOT_LOWERCASE`), so a client tells it apart on every route that
      // validates a username without reading the English sentence.
      const details = {
        issues: error.issues.map((issue) => ({
          path: issue.path.join('.'),
          message: issue.message,
          code: issue.code,
        })),
      };
      throw error.issues.some((issue) => issue.message === USERNAME_LOWERCASE_MESSAGE)
        ? new UsernameNotLowercaseError('Validation failed', details)
        : new BadRequestError('Validation failed', details);
    }
    throw error;
  }
}

/**
 * Express middleware that validates request body, params, and/or query against Zod schemas.
 *
 * On success the parsed (and potentially transformed) values replace the raw
 * values on `req`, so downstream handlers receive clean, typed data.
 *
 * On failure a BadRequestError is thrown with structured Zod issue details,
 * which the global errorHandler middleware serialises into a 400 JSON response.
 */
export function validate(schemas: ValidationSchemas) {
  return (req: Request<NamedRouteParams>, _res: Response, next: NextFunction): void => {
    if (schemas.body) {
      req.body = parseValidatedRequestValue(schemas.body, req.body);
    }
    if (schemas.params) {
      // A route schema may coerce params (for example policyVersion) to numbers.
      Object.assign(req, { params: parseValidatedRequestValue(schemas.params, req.params) });
    }
    if (schemas.query) {
      // Express 5 serves `req.query` from a getter on the request prototype,
      // so an assignment throws; the parsed value is defined on the request
      // itself, which shadows the getter for every handler after this one.
      Object.defineProperty(req, 'query', {
        value: parseValidatedRequestValue(schemas.query, req.query),
        configurable: true,
        enumerable: true,
        writable: true,
      });
    }
    next();
  };
}
