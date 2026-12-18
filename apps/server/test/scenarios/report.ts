import { cleanUp, runScenario } from './harness.ts';
import { SCENARIOS } from './scenarios.ts';

// npm run scenarios: each scenario, whether it holds, reproduces or shows an
// accepted risk, and what happened. The test suite asserts the same; this says
// it in words.

let unexpected = 0;
for (const scenario of SCENARIOS) {
	const episode = await runScenario(scenario);
	const problem = scenario.check(episode);
	const finding = scenario.finding === undefined ? '' : `finding ${scenario.finding} · `;

	let mark: string;
	if (episode.scriptProblems.length > 0) {
		mark = 'BROKEN SCRIPT';
		unexpected += 1;
	} else if (scenario.status === 'guards') {
		mark = problem ? 'BROKEN' : 'holds';
		unexpected += problem ? 1 : 0;
	} else if (scenario.status === 'reproduces') {
		mark = problem ? 'reproduces' : 'FIXED: flip to guards';
		unexpected += problem ? 0 : 1;
	} else {
		mark = problem ? 'accepted' : 'CHANGED: flip to guards';
		unexpected += problem ? 0 : 1;
	}

	console.log(`${mark.padEnd(22)} ${finding}${scenario.title}`);
	if (episode.scriptProblems.length > 0) {
		console.log(`${''.padEnd(22)} ${episode.scriptProblems.join('; ')}`);
	} else if (problem) {
		console.log(`${''.padEnd(22)} → ${problem}`);
	}
}
await cleanUp();
process.exitCode = unexpected > 0 ? 1 : 0;
