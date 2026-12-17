import { describe, expect, it } from 'vitest';
import { count, files, formatBytes, number, tally, timeLeft, uploadedLine, uploadedOf, wasWere } from '../src/send/words';

const MIN = 60_000;

describe('timeLeft', () => {
  it('says less than a minute below half a minute', () => {
    expect(timeLeft(0)).toBe('Less than a minute left');
    expect(timeLeft(29_999)).toBe('Less than a minute left');
  });

  it('rounds to the nearest minute under an hour', () => {
    expect(timeLeft(30_000)).toBe('About 1 minute left');
    expect(timeLeft(89_000)).toBe('About 1 minute left');
    expect(timeLeft(90_000)).toBe('About 2 minutes left');
    expect(timeLeft(59 * MIN)).toBe('About 59 minutes left');
  });

  it('switches to hours and minutes from sixty minutes, dropping a zero remainder', () => {
    expect(timeLeft(60 * MIN)).toBe('About 1 hour left');
    expect(timeLeft(61 * MIN)).toBe('About 1 hour 1 minute left');
    expect(timeLeft(125 * MIN)).toBe('About 2 hours 5 minutes left');
    expect(timeLeft(1500 * MIN)).toBe('About 25 hours left');
  });

  it('rounds 59.6 minutes up into an hour rather than showing 60 minutes', () => {
    expect(timeLeft(59.6 * MIN)).toBe('About 1 hour left');
  });
});

describe('count and number', () => {
  it('pluralizes and groups thousands', () => {
    expect(count(1, 'photo')).toBe('1 photo');
    expect(count(0, 'photo')).toBe('0 photos');
    expect(count(1234, 'photo')).toBe('1,234 photos');
    expect(number(1234567)).toBe('1,234,567');
  });
});

describe('formatBytes', () => {
  it('uses one decimal under ten, none above, and steps up each 1024', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024)).toBe('1.0 KB');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(10 * 1024)).toBe('10 KB');
    expect(formatBytes(5 * 1024 ** 2)).toBe('5.0 MB');
    expect(formatBytes(3 * 1024 ** 3)).toBe('3.0 GB');
    expect(formatBytes(2000 * 1024 ** 3)).toBe('2000 GB');
  });
});

describe('files', () => {
  it('names photos alone as before, and videos when there are any', () => {
    expect(files(tally(['A.JPG', 'B.jpeg']))).toBe('2 photos');
    expect(files(tally(['A.JPG']))).toBe('1 photo');
    expect(files(tally(['A.MP4']))).toBe('1 video');
    expect(files(tally(['A.JPG', 'B.JPG', 'C.mp4', 'D.MOV']))).toBe('2 photos and 2 videos');
    expect(files({ photos: 1200, videos: 1 })).toBe('1,200 photos and 1 video');
  });
});

describe('uploadedLine', () => {
  it('agrees with one file and says All only for more than one', () => {
    expect(uploadedLine({ photos: 0, videos: 1 }, { photos: 0, videos: 1 })).toBe('The video is uploaded');
    expect(uploadedLine({ photos: 1, videos: 0 }, { photos: 1, videos: 0 })).toBe('The photo is uploaded');
    expect(uploadedLine({ photos: 3, videos: 2 }, { photos: 3, videos: 2 })).toBe('All 3 photos and 2 videos are uploaded');
  });

  it('counts only what went up when some were left out', () => {
    expect(uploadedLine({ photos: 1, videos: 0 }, { photos: 1, videos: 1 })).toBe('1 photo is uploaded');
    expect(uploadedLine({ photos: 4, videos: 0 }, { photos: 4, videos: 1 })).toBe('4 photos are uploaded');
  });

  it('says was for one file and were for more', () => {
    expect(wasWere(['a.jpg'])).toBe('was');
    expect(wasWere(['a.jpg', 'b.jpg'])).toBe('were');
  });
});

describe('uploadedOf', () => {
  it('says how many of the folder uploaded', () => {
    expect(uploadedOf({ photos: 200, videos: 0 }, { photos: 203, videos: 0 })).toBe('200 of 203 photos are uploaded');
    expect(uploadedOf({ photos: 0, videos: 1 }, { photos: 0, videos: 2 })).toBe('1 of 2 videos is uploaded');
    expect(uploadedOf({ photos: 1200, videos: 2 }, { photos: 1200, videos: 4 })).toBe('1,202 of 1,204 photos and videos are uploaded');
  });

  it('says none were uploaded', () => {
    expect(uploadedOf({ photos: 0, videos: 0 }, { photos: 1, videos: 0 })).toBe('The photo wasn’t uploaded');
    expect(uploadedOf({ photos: 0, videos: 0 }, { photos: 0, videos: 1 })).toBe('The video wasn’t uploaded');
    expect(uploadedOf({ photos: 0, videos: 0 }, { photos: 3, videos: 0 })).toBe('None of the 3 photos were uploaded');
  });
});
