import { PUBLIC_ID_LENGTH, generatePublicId } from './public-id.util';

describe('generatePublicId', () => {
  it('returns an 11-character base62 string', () => {
    const id = generatePublicId();

    expect(id).toHaveLength(PUBLIC_ID_LENGTH);
    expect(id).toMatch(/^[0-9A-Za-z]{11}$/);
  });

  it('does not repeat across a large sample', () => {
    const ids = new Set(Array.from({ length: 5000 }, () => generatePublicId()));

    expect(ids.size).toBe(5000);
  });
});
