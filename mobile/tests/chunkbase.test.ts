/**
 * Liens Chunkbase : le format réel est celui du code du site
 * (`#seed=…&platform=…&x=…&z=…`), pas une query inventée.
 */

import { describe, expect, it } from 'vitest';
import {
  chunkbaseMapUrl,
  chunkbasePlatform,
  chunkbaseStrongholdUrl,
  parseVersion,
} from '../src/bedrock/chunkbase';

describe('versions Chunkbase', () => {
  it('lit une version Bedrock', () => {
    expect(parseVersion('1.21.70')).toEqual({ major: 1, minor: 21, patch: 70 });
    expect(parseVersion('Bedrock 26.60')).toEqual({ major: 26, minor: 60, patch: 0 });
    expect(parseVersion('')).toBeNull();
  });

  it('associe la bonne plateforme Bedrock', () => {
    expect(chunkbasePlatform('1.21.70')).toBe('bedrock_1_21_60');
    expect(chunkbasePlatform('1.21.111')).toBe('bedrock_1_21_110');
    expect(chunkbasePlatform('1.21.120')).toBe('bedrock_1_21_120');
    expect(chunkbasePlatform('1.20.70')).toBe('bedrock_1_20_60');
    expect(chunkbasePlatform('1.26.60')).toBe('bedrock_26_60');
    expect(chunkbasePlatform('26.60')).toBe('bedrock_26_60');
    expect(chunkbasePlatform('1.26.70')).toBe('bedrock_26_70');
    expect(chunkbasePlatform(undefined)).toBe('bedrock_26_60');
  });

  it('construit un lien Stronghold centré sur le joueur', () => {
    const url = chunkbaseStrongholdUrl({
      seed: '-1234567890123456789',
      x: 12.7,
      z: -8.2,
      version: '1.21.70',
    });

    expect(url.startsWith('https://www.chunkbase.com/apps/stronghold-finder#')).toBe(true);
    const params = new URLSearchParams(url.slice(url.indexOf('#') + 1));
    expect(params.get('seed')).toBe('-1234567890123456789');
    expect(params.get('platform')).toBe('bedrock_1_21_60');
    expect(params.get('x')).toBe('12');
    expect(params.get('z')).toBe('-9');
    expect(params.get('dimension')).toBe('overworld');
    expect(params.get('pois')).toBe('St');
  });

  it('construit aussi la carte complète de la seed', () => {
    const url = chunkbaseMapUrl({ seed: '42', x: 1, z: 2, version: '1.26.60' });
    expect(url.startsWith('https://www.chunkbase.com/apps/seed-map#')).toBe(true);
    const params = new URLSearchParams(url.slice(url.indexOf('#') + 1));
    expect(params.get('seed')).toBe('42');
    expect(params.get('platform')).toBe('bedrock_26_60');
    expect(params.get('pois')).toBeNull();
  });

  it('accepte le zoom, la dimension et les points d’intérêt', () => {
    const url = chunkbaseStrongholdUrl({
      seed: '42',
      x: 0,
      z: 0,
      version: '1.26.60',
      zoom: 1.5,
      dimension: 'nether',
      pois: 'St-F',
    });
    const params = new URLSearchParams(url.slice(url.indexOf('#') + 1));
    expect(params.get('zoom')).toBe('1.5');
    expect(params.get('dimension')).toBe('nether');
    expect(params.get('pois')).toBe('St-F');
    expect(params.get('platform')).toBe('bedrock_26_60');
  });
});
