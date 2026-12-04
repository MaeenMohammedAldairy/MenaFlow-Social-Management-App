/**
 * Node test reporter: emits standard TAP on stdout and appends every executed
 * test file (`event.data.file`) to `MENAFLOW_TEST_FILES_LOG` so CI can prove
 * every PostgreSQL-gated suite was discovered and run (Node's built-in TAP
 * reporter omits `location` on passing tests).
 */
import { appendFileSync } from "node:fs";
import { tap } from "node:test/reporters";

export default async function* pgTapReporter(source) {
  const logPath = process.env.MENAFLOW_TEST_FILES_LOG;
  async function* tee() {
    for await (const event of source) {
      const file = event.data?.file;
      if (logPath && file && event.type?.startsWith("test:")) {
        appendFileSync(logPath, `${file}\n`);
      }
      yield event;
    }
  }
  yield* tap(tee());
}
