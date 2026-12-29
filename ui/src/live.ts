import {useCallback, useRef, useState} from 'react';

/** A value for drawing that code running later can also read as it is by then. */
export function useLive<T>(initial: T) {
  const [value, set] = useState(initial);
  const ref = useRef(value);
  return [value, ref, useCallback((v: T) => set((ref.current = v)), [])] as const;
}
