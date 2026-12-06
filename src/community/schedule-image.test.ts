import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_IMAGE_LIMITS,
  imageContentsKind,
  imageFileProblem,
  imageSizeProblem
} from './schedule-image';

const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const jpegHeader = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const webpHeader = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x24, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]);

describe('schedule screenshot bounds', () => {
  it('accepts only JPEG, PNG and WebP file types', () => {
    expect(imageFileProblem({ name: 'schedule.png', type: 'image/png', size: 1024 })).toBeNull();
    expect(imageFileProblem({ name: 'schedule.jpg', type: 'image/jpeg', size: 1024 })).toBeNull();
    expect(imageFileProblem({ name: 'schedule.webp', type: 'image/webp', size: 1024 })).toBeNull();
    expect(imageFileProblem({ name: 'schedule.gif', type: 'image/gif', size: 1024 })).toMatch(/JPEG, PNG or WebP/i);
    expect(imageFileProblem({ name: 'schedule.svg', type: 'image/svg+xml', size: 1024 })).toMatch(/JPEG, PNG or WebP/i);
    expect(imageFileProblem({ name: 'empty.png', type: 'image/png', size: 0 })).toMatch(/empty/i);
  });

  it('rejects files above the documented size and pixel limits', () => {
    expect(SCHEDULE_IMAGE_LIMITS).toMatchObject({
      maxBytes: 10 * 1024 * 1024,
      maxPixels: 24_000_000,
      minSide: 200,
      maxSide: 8000
    });
    expect(
      imageFileProblem({ name: 'huge.png', type: 'image/png', size: SCHEDULE_IMAGE_LIMITS.maxBytes + 1 })
    ).toMatch(/10 MB/i);
    expect(imageSizeProblem(8000, 3001)).toMatch(/24 megapixels/i);
    expect(imageSizeProblem(199, 900)).toMatch(/too small/i);
    expect(imageSizeProblem(8001, 900)).toMatch(/too wide or tall/i);
    expect(imageSizeProblem(1200, 900)).toBeNull();
  });

  it('checks the bytes so a renamed file is not treated as an image', () => {
    expect(imageContentsKind(pngHeader)).toBe('image/png');
    expect(imageContentsKind(jpegHeader)).toBe('image/jpeg');
    expect(imageContentsKind(webpHeader)).toBe('image/webp');
    expect(imageContentsKind(new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0, 0, 0]))).toBeNull();
    expect(
      imageFileProblem({ name: 'fake.png', type: 'image/png', size: 1024 }, pngHeader)
    ).toBeNull();
    expect(
      imageFileProblem({ name: 'fake.png', type: 'image/png', size: 1024 }, jpegHeader)
    ).toMatch(/contents do not match/i);
    expect(
      imageFileProblem({ name: 'fake.webp', type: 'image/webp', size: 1024 }, jpegHeader)
    ).toMatch(/contents do not match/i);
  });
});
