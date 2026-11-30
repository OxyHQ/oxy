import { integerCheck } from './numberChecks';
import { utf16MaxLength, utf16MinLength } from './stringChecks';
/**
 * Topic observations and relations (oxy ADR 0060).
 *
 * A product reports ITEMS (a post, an episode, a listing) with the topics each
 * carries; Oxy counts them and derives which topics are related. These schemas
 * are the wire shape of `POST /topics/observations` and
 * `GET /topics/:slug/related`.
 */

import { z } from 'zod';

/** Items one observation call may carry. */
export const TOPIC_OBSERVATION_MAX_ITEMS = 500;

/** Topics one item may name; the server keeps the heaviest 8 of them. */
export const TOPIC_OBSERVATION_MAX_TOPICS_PER_ITEM = 32;

/** The longest `source` identifier a reporting product may use. */
export const TOPIC_OBSERVATION_SOURCE_MAX_LENGTH = 40;

export const topicObservationItemSchema = z.object({
  topics: z
    .array(
      z.object({
        topicId: z.string().trim().check(utf16MinLength(1), utf16MaxLength(64)),
        /** How central the topic is to the item; only used to pick the heaviest 8. */
        weight: z.number().positive().max(1_000_000).optional(),
      }),
    )
    .min(1)
    .max(TOPIC_OBSERVATION_MAX_TOPICS_PER_ITEM),
});

export const topicObservationRequestSchema = z.object({
  /** The reporting product, e.g. `mention`. Not a closed set. */
  source: z
    .string()
    .trim()
    .check(utf16MinLength(1), utf16MaxLength(TOPIC_OBSERVATION_SOURCE_MAX_LENGTH)),
  items: z.array(topicObservationItemSchema).min(1).max(TOPIC_OBSERVATION_MAX_ITEMS),
});

export const topicObservationResponseSchema = z.object({
  /** Items that carried at least one known topic. */
  items: z.number().check(integerCheck()).nonnegative(),
  /** Distinct topic ids that did not exist and were ignored. */
  unknownTopics: z.number().check(integerCheck()).nonnegative(),
});

export const relatedTopicSchema = z.object({
  topic: z.object({
    _id: z.string(),
    name: z.string(),
    slug: z.string(),
    displayName: z.string(),
    type: z.enum(['category', 'topic', 'entity']),
  }),
  /** Strength in (0, 1]: the weaker direction of the smoothed conditional. */
  score: z.number().positive().max(1),
  /** Items that carried both topics. */
  cooccurrence: z.number().check(integerCheck()).positive(),
});

export const relatedTopicsResponseSchema = z.object({
  related: z.array(relatedTopicSchema),
});

export type TopicObservationItem = z.infer<typeof topicObservationItemSchema>;
export type TopicObservationRequest = z.infer<typeof topicObservationRequestSchema>;
export type TopicObservationResponse = z.infer<typeof topicObservationResponseSchema>;
export type RelatedTopic = z.infer<typeof relatedTopicSchema>;
export type RelatedTopicsResponse = z.infer<typeof relatedTopicsResponseSchema>;
