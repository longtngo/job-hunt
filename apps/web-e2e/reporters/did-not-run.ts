import type {
  Reporter,
  FullConfig,
  Suite,
  TestCase,
  FullResult,
} from '@playwright/test/reporter';

// A project whose dependency failed has its test groups dropped entirely (Playwright
// runner: hasFailedDeps), so its tests never call onTestBegin/onTestEnd. The run can
// still look green. This reporter prints one line when that happens and fails the run.
class DidNotRunReporter implements Reporter {
  // Project name -> the ids of the tests it collected, recorded at onBegin (after filtering).
  private collected = new Map<string, string[]>();
  // Ids of tests that reported onTestEnd. A deliberate test.skip() reports too (status
  // 'skipped'), so it is never counted as "did not run".
  private reported = new Set<string>();

  printsToStdio(): boolean {
    // The preset's html reporter returns false, so Playwright prepends its own progress
    // reporter. Returning true here would suppress that and change the existing output,
    // so stay false and print with console.log directly.
    return false;
  }

  onBegin(_config: FullConfig, suite: Suite): void {
    for (const projectSuite of suite.suites) {
      const name = projectSuite.project()?.name;
      if (name) this.collected.set(name, projectSuite.allTests().map((t) => t.id));
    }
  }

  onTestEnd(test: TestCase): void {
    this.reported.add(test.id);
  }

  // async so the status override matches Reporter.onEnd's `Promise<...> | void` signature;
  // the runner awaits it, so returning { status: 'failed' } still flips the exit code.
  async onEnd(result: FullResult): Promise<{ status?: FullResult['status'] } | undefined | void> {
    // The run was cut short - the user stopped it, or the global timeout was reached - and
    // Playwright says so loudly: say nothing and leave the exit alone.
    if (result.status === 'interrupted' || result.status === 'timedout') return;

    // A mode that dispatches nothing (--list) collects every project's tests and reports
    // none, which is exactly the shape counted below. The root project has no dependencies,
    // so whenever a dependency-blocked project is counted the root ran and reported; a run
    // with zero reported tests has nothing to warn about.
    if (this.reported.size === 0) return;

    const parts: string[] = [];
    let total = 0;
    for (const [name, ids] of this.collected) {
      // Only a project that collected tests but reported none never ran. A project that
      // reported at least one test ran, so its own unrun tests (a serial file's first
      // failure, a failed hook) are already reported loudly by Playwright: say nothing.
      if (ids.length === 0 || ids.some((id) => this.reported.has(id))) continue;
      parts.push(`${name}: ${ids.length}`);
      total += ids.length;
    }
    if (total === 0) return;

    console.log(
      `${total} ${total === 1 ? 'test' : 'tests'} did NOT run (${parts.join(', ')}) ` +
        `because an earlier project failed; this result is not near-green`,
    );

    // Only fail a run that would otherwise pass; never overwrite failed/timedout/interrupted.
    if (result.status === 'passed') return { status: 'failed' };
  }
}

export default DidNotRunReporter;
