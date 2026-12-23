import request from 'supertest';
import { it, expect } from 'vitest';
import { app } from '../src/app.js';

it('limits public calls, but not the coach page the website fetches for every visitor', async () => {
  const hit = async (path: string, times: number) => {
    let last = 0;
    for (let i = 0; i < times; i++) last = (await request(app).get(path)).status;
    return last;
  };
  expect(await hit('/api/coaches/nobody', 310)).toBe(404);
  expect(await hit('/api/coaches/nobody/slots?type=x', 301)).toBe(429);
}, 30_000);
