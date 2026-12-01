// The registry's lane for an app lives in `@oxy.so/core/session` (core 7.68.0),
// which the cold boot and the React-free web session share; this module keeps
// the package's import site.
export {
  classifyApplicationSessionLane,
  resolveApplicationSessionLane,
} from '@oxy.so/core/session';
