import { readFile } from 'node:fs/promises';
import { TASKS, type Episode } from './tasks.ts';

// Re-runs today's checks over a saved run, so a corrected check doesn't need
// the model again. Only the checks change: attempts, tokens and time are as run.
//
//   npx tsx evals/authoring/rescore.ts evals/results/authoring-….json

const file = process.argv[2];
if (!file) throw new Error('Give a results file: evals/results/authoring-….json');
const { model, label, results } = JSON.parse(await readFile(file, 'utf8')) as {
  model: string;
  label?: string;
  results: { task: string; trial: number; passed: boolean; why?: string; crashed?: string; episode: Episode }[];
};

let passed = 0;
for (const r of results) {
  const task = TASKS.find((t) => t.id === r.task);
  const why = r.crashed ? `crashed: ${r.crashed}` : task ? task.check(r.episode) : 'no such task any more';
  if (!why) passed++;
  const was = r.passed ? 'pass' : 'fail';
  const now = why ? 'fail' : 'pass';
  console.log(`${now}${now !== was ? ` (was ${was})` : ''}  ${r.task} #${r.trial}${why ? `  ${why}` : ''}`);
}
console.log(`\n${model}${label ? ` (${label})` : ''}: passed ${passed} of ${results.length}.`);
