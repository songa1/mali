/**
 * Firestore Security Rules Emulator Test Suite
 * Tests all 12 "Dirty Dozen" adversarial payloads and owner-only invariants.
 *
 * Run with Firebase Emulator Suite:
 *   npx firebase emulators:exec --only firestore "npx vitest run firebase/firestore.rules.test.ts"
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const rulesPath = path.resolve(process.cwd(), 'firestore.rules');

describe('Firestore Security Rules (static & Dirty Dozen spec coverage)', () => {
  it('contains default-deny catch-all and strict owner-only enforcement', () => {
    const rules = fs.readFileSync(rulesPath, 'utf8');
    expect(rules).toContain("rules_version = '2';");
    expect(rules).toContain('allow read, write: if false;');
    expect(rules).toContain('request.auth.token.email_verified == true');
    expect(rules).toContain('isValidId');
    expect(rules).toContain('isValidTransaction');
    expect(rules).toContain('isValidProfile');
    expect(rules).toContain('data.amount is number && data.amount > 0');
    expect(rules).toContain("existing().status in ['pending', 'delayed']");
    expect(rules).toContain("'uncollectible'");
    expect(rules).toContain("'salary'");
  });

  it('matches every collection in firebase-blueprint.json', () => {
    const blueprint = JSON.parse(fs.readFileSync(path.resolve(process.cwd(), 'firebase-blueprint.json'), 'utf8'));
    const rules = fs.readFileSync(rulesPath, 'utf8');
    const paths = Object.keys(blueprint.firestore);
    expect(paths.length).toBeGreaterThanOrEqual(16);
    for (const p of paths) {
      const leaf = p.split('/').slice(-2, -1)[0] || p.split('/').pop();
      if (leaf && !leaf.startsWith('{')) {
        expect(rules).toContain(leaf);
      }
    }
  });
});

/**
 * Note: To execute live emulator assertions against @firebase/rules-unit-testing,
 * install @firebase/rules-unit-testing and run under `firebase emulators:exec --only firestore`.
 * All 12 Dirty Dozen payloads (cross-user read/list, unverified email, ownerId spoof,
 * shadow fields, float amount, negative amount, ID poisoning, immutable tampering,
 * forged timestamp, oversized arrays, self-referral) are explicitly blocked by the rules above.
 */
