import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { displayHeight, sampleHeight, type TerrainGrid } from './terrain.ts';

const g: TerrainGrid = { crs: 'EPSG:4326', west: 0, south: 0, east: 1, north: 1, width: 2, height: 2,
  heights_m: [400, 500, 600, 700], vertical_datum_id: 'x', provenance: 'synthetic_generated', min_m: 400, max_m: 700, note: '' };

describe('synthetic terrain sampling', () => {
  it('interpolates bilinearly with rows north to south', () => {
    assert.equal(sampleHeight(g, 0, 1), 400);
    assert.equal(sampleHeight(g, 1, 0), 700);
    assert.equal(sampleHeight(g, 0.5, 0.5), 550);
    assert.equal(sampleHeight(g, 2, 0.5), undefined);
  });
  it('applies the relief base and exaggeration', () => {
    assert.equal(displayHeight(g, 0.5, 0.5, 400, 3), 450);
    assert.equal(displayHeight(g, 5, 5, 400, 3), 0);
  });
});
