if (process.env.STRYKER_MUTATOR_WORKER !== undefined) {
  const { fc } = await import("@fast-check/vitest");
  fc.configureGlobal({ seed: 1 });
}
