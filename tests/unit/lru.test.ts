import { describe, expect, it } from 'vitest';
import { Lru } from '../../server/lru';

const lru = (entries: number, bytes: number) => new Lru<string>(entries, bytes, s => s.length);

describe('Lru (the size-bounded cache behind popular campaign lists)', () => {
  it('remembers what it is given', () => {
    const c = lru(5, 100);
    c.set('a', 'one');
    expect(c.get('a')).toBe('one');
    expect(c.get('missing')).toBeUndefined();
  });

  it('forgets the least recently used entry first when it has too many', () => {
    const c = lru(2, 100);
    c.set('a', '1'); c.set('b', '2');
    c.get('a');                                       // a is now more recent than b
    c.set('c', '3');
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe('1');
    expect(c.get('c')).toBe('3');
  });

  it('stays within its memory budget', () => {
    const c = lru(100, 10);
    c.set('a', '1234'); c.set('b', '1234'); c.set('c', '1234');          // 12 > 10: the oldest goes
    expect(c.get('a')).toBeUndefined();
    expect(c.get('b')).toBe('1234');
    expect(c.size).toBe(2);
  });

  it('never stores something bigger than the whole budget, and replacing an entry does not double count it', () => {
    const c = lru(10, 5);
    c.set('big', '123456');
    expect(c.get('big')).toBeUndefined();
    c.set('a', '12345'); c.set('a', '12345'); c.set('a', '12345');
    expect(c.get('a')).toBe('12345');
    expect(c.size).toBe(1);
  });
});
