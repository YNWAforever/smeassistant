export class FixtureCleanupError extends AggregateError {
  constructor(readonly failures: readonly Error[]) {
    super(failures, `Could not clean up ${failures.map(failure => failure.message).join(", ")}.`);
  }
}

export async function cleanupFixtures(steps: readonly (readonly [string, () => void | Promise<void>])[]) {
  const failures: Error[] = [];
  for (const [name, stop] of steps) {
    try {
      await stop();
    } catch (cause) {
      if (cause instanceof FixtureCleanupError) failures.push(...cause.failures);
      else failures.push(new Error(name, { cause }));
    }
  }
  if (failures.length) throw new FixtureCleanupError(failures);
}
