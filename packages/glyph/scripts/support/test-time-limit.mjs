// Loaded into every test process: a file that never ends says its name and what holds it, instead of stopping the run.
if (process.env.NODE_TEST_CONTEXT !== undefined) {
  setTimeout(
    () => {
      console.error(`${process.argv[1]} did not end in time; open: ${process.getActiveResourcesInfo().join(', ')}`);
      process.exit(1);
    },
    Number(process.env.GLYPH_TEST_TIME_LIMIT ?? 300_000),
  ).unref();
}
