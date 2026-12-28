import { useEffect, useState } from 'react';

/** Re-render on an interval, so a relative time like "5m ago" stays true. */
export function useMinuteTick() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
}
