import { Controller, Get } from '@nestjs/common';
import { JOB_LINK_RULES } from '@jh/shared';

/**
 * The job-link rules the extension fetches and caches: `id` and `pattern` only. The `sample`s and `nonSamples`
 * stay server-side, where the drift tests use them. Read-only, and behind the unchanged `requestGuard`: a
 * service worker's GET arrives with `sec-fetch-site: none`, which the guard already admits.
 */
@Controller('job-link-rules')
export class JobLinkRulesController {
  @Get() list() {
    return JOB_LINK_RULES.map(({ id, pattern }) => ({ id, pattern }));
  }
}