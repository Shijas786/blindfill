import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizeRecord, normalizeDeployment, explorerTxUrl } from '../js/evidence.js';

const evidence = JSON.parse(readFileSync(new URL('../evidence.json', import.meta.url), 'utf8'));

test('published evidence.json normalizes cleanly', () => {
  assert.equal(evidence.chainId, 97);
  const d = normalizeDeployment(evidence.deployment);
  if (evidence.deployment) assert.ok(d.contracts.every((c) => c.address), 'every deployment address validates');
  for (const [i, raw] of (evidence.records ?? []).entries()) {
    const rec = normalizeRecord(raw, i);
    assert.equal(rec.valid, true, `record ${i}: ${rec.problems.join('; ')}`);
    assert.ok(rec.steps.every((s) => explorerTxUrl(s.hash, 97)), `record ${i} links every transaction`);
    assert.equal(rec.outcome, raw.winner ? 'funded' : 'refused');
  }
});
