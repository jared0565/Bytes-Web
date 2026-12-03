// Nothing is deployed unless the tests pass first.
//
// The deploy workflow used to deploy both API workers, then build the website, and it never ran
// the workers' own tests or the type check. A broken worker change went live before anything
// could stop it. The workflow now has a test job that every deploy waits for, and the same job
// runs on every pull request.
//
// This reads the workflow as text. It is a guard on its shape, not a YAML parser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const text = readFileSync(new URL('../../.github/workflows/deploy-worker.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// The lines of one job: from its "  name:" line to the next line indented the same way.
function job(name) {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `  ${name}:`);
  if (start === -1) return '';
  let end = lines.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  if (end === -1) end = lines.length;
  return lines.slice(start, end).join('\n');
}

const tests = job('test');
const deploy = job('deploy');

test('the workflow has a test job and a deploy job', () => {
  assert.ok(tests, 'no test job');
  assert.ok(deploy, 'no deploy job');
});

test('the deploy job waits for the test job', () => {
  assert.match(deploy, /^ {4}needs: test$/m);
});

test('the test job runs on pull requests, and only a push or a manual start on main deploys', () => {
  assert.match(text, /^ {2}pull_request:/m);
  // The manual start redeploys main when GitHub loses a push's run (as it did for #151)
  assert.match(text, /^ {2}workflow_dispatch:/m);
  assert.match(
    deploy,
    /^ {4}if: \(github\.event_name == 'push' \|\| github\.event_name == 'workflow_dispatch'\) && github\.ref == 'refs\/heads\/main'$/m,
  );
});

test('the test job runs every suite: both workers, the type check and the website build', () => {
  const step = (dir) => {
    const at = tests.indexOf(`working-directory: '${dir}'`);
    assert.notEqual(at, -1, `no step works in ${dir}`);
    const next = tests.indexOf('- name:', at);
    return tests.slice(at, next === -1 ? undefined : next);
  };
  const chat = step('chatbot-api');
  assert.match(chat, /node test\/run\.mjs/);
  assert.match(chat, /npx tsc --noEmit -p \./);
  assert.match(step('bytes-website/crm-api-worker'), /node test\/run\.mjs/);
  assert.match(step('bytes-website'), /npm run build/);
});

test('nothing is deployed from the test job', () => {
  assert.doesNotMatch(tests, /wrangler-action/);
  assert.doesNotMatch(tests, /secrets\./);
});

test('packages are installed from their lock files', () => {
  assert.doesNotMatch(text, /npm install/);
  assert.match(text, /npm ci/);
});

test('the test job pins a Node version the worker tests can run on', () => {
  // crm-api's tests use node:sqlite, which needs Node 22.5 or later
  const m = tests.match(/node-version: '(\d+)'/);
  assert.ok(m, 'no pinned Node version');
  assert.ok(Number(m[1]) >= 24, `Node ${m[1]} is older than the version the tests are run on`);
});
