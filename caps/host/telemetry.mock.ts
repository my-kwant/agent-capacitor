import z from 'zod';
import telemetry from './telemetry.ts';

type Data = z.infer<typeof telemetry.input>;

export default function mock(): Data {
  return {
    poll_interval_ms: 2000
  }
}
