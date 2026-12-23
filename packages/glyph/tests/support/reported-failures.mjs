/**
 * Runs `operation` and returns what it reported as uncaught, in order. {@link throwingReports} is for a test that
 * expects none and must not pass over one.
 */
export function reportsOf(operation) {
  const reports = [];
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'reportError');
  globalThis.reportError = (error) => void reports.push(error);
  try {
    operation();
  } finally {
    if (previous === undefined) delete globalThis.reportError;
    else Object.defineProperty(globalThis, 'reportError', previous);
  }
  return reports;
}

/** Runs `operation` to its end, then throws what it reported, so a failure no test expects fails the test. */
export function throwingReports(operation) {
  const reports = reportsOf(operation);
  if (reports.length === 1) throw reports[0];
  if (reports.length > 1) throw new AggregateError(reports, 'several failures were reported');
}
