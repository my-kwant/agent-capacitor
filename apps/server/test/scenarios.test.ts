import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { cleanUp, runScenario } from './scenarios/harness.ts';
import { SCENARIOS } from './scenarios/scenarios.ts';

// A "guards" scenario fails when its guarantee breaks. A "reproduces"
// scenario fails when its issue no longer happens: the fix worked, so flip it
// to "guards" and it keeps the fix from regressing. An "accepted" scenario
// fails like a reproduction, but its risk is by design: it shows what a
// developer's decision allows, so a change there is worth a look.

after(cleanUp);

describe('scenarios', () => {
	for (const scenario of SCENARIOS) {
		const finding = scenario.finding === undefined ? '' : ` (finding ${scenario.finding})`;
		test(`${scenario.status}: ${scenario.title}${finding}`, async () => {
			const episode = await runScenario(scenario);
			assert.deepEqual(episode.scriptProblems, [], 'the script itself went wrong, so the scenario shows nothing');
			const problem = scenario.check(episode);
			if (scenario.status === 'guards') {
				assert.equal(problem, undefined, problem);
			} else if (scenario.status === 'reproduces') {
				assert.ok(problem, 'this no longer reproduces: if a fix landed, flip the scenario to "guards"');
			} else {
				assert.ok(problem, 'this accepted risk no longer happens: if the design changed, flip the scenario to "guards"');
			}
		});
	}
});
