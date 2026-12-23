import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAPTERS, OPENING_CAMERA, STARTS, TOTAL, cameraAt, chapterAt, progress } from './introStory.ts';

test('chapters cover the whole loop in story order and fit a short intro', () => {
  assert.deepEqual(CHAPTERS.map(c => c.id), ['clouds', 'rain', 'runoff', 'generate', 'transmit', 'supply', 'return', 'overview']);
  assert.equal(STARTS[0], 0);
  for (let i = 1; i < STARTS.length; i++) assert.ok(Math.abs(STARTS[i] - (STARTS[i - 1] + CHAPTERS[i - 1].duration)) < 1e-9);
  assert.ok(TOTAL > 15 && TOTAL < 30, `intro length ${TOTAL}s`);
  // Every phase 1–4 is told at least once
  for (const p of [1, 2, 3, 4]) assert.ok(CHAPTERS.some(c => c.phase === p), `phase ${p}`);
});

test('chapterAt and progress are consistent at boundaries', () => {
  assert.equal(chapterAt(-1), 0);
  assert.equal(chapterAt(0), 0);
  CHAPTERS.forEach((c, i) => {
    assert.equal(chapterAt(STARTS[i] + 0.01), i);
    assert.equal(progress(STARTS[i] - 0.01, c.id), 0);
    assert.equal(progress(STARTS[i] + c.duration + 0.01, c.id), 1);
  });
  assert.equal(chapterAt(TOTAL + 100), CHAPTERS.length - 1);
});

test('camera starts at the opening pose and ends each chapter on its keyframe', () => {
  assert.deepEqual(cameraAt(0).camera, OPENING_CAMERA.camera);
  CHAPTERS.forEach((c, i) => {
    const end = cameraAt(STARTS[i] + c.duration - 1e-9);
    end.camera.forEach((v, k) => assert.ok(Math.abs(v - c.camera[k]) < 1e-3));
  });
});
