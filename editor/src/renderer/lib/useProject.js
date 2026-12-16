import { useCallback, useRef, useState } from 'react';

const LIMIT = 200;

/**
 * Project state with undo/redo.
 * update(fn)                 -> clones the project, lets fn mutate the clone, records an undo step.
 * update(fn, { live: true }) -> same but merges into the current step (for drags: call begin() first).
 */
export function useProject(initial) {
  const [state, setState] = useState(() => ({
    project: typeof initial === 'function' ? initial() : initial, past: [], future: [],
  }));
  const dragBase = useRef(null);

  const update = useCallback((fn, { live = false } = {}) => {
    setState((s) => {
      const draft = structuredClone(s.project);
      const r = fn(draft);
      const next = r && typeof r === 'object' && r.tracks ? r : draft;
      if (live) return { ...s, project: next };
      return { project: next, past: [...s.past, s.project].slice(-LIMIT), future: [] };
    });
  }, []);

  /** Snapshot before a drag; commit() records a single undo step for the whole drag. */
  const begin = useCallback(() => {
    setState((s) => { dragBase.current = s.project; return s; });
  }, []);
  const commit = useCallback(() => {
    setState((s) => {
      const base = dragBase.current;
      dragBase.current = null;
      if (!base || base === s.project) return s;
      return { project: s.project, past: [...s.past, base].slice(-LIMIT), future: [] };
    });
  }, []);

  const undo = useCallback(() => setState((s) => (s.past.length
    ? { project: s.past[s.past.length - 1], past: s.past.slice(0, -1), future: [s.project, ...s.future] } : s)), []);
  const redo = useCallback(() => setState((s) => (s.future.length
    ? { project: s.future[0], past: [...s.past, s.project], future: s.future.slice(1) } : s)), []);
  const reset = useCallback((project) => setState({ project, past: [], future: [] }), []);

  return {
    project: state.project, update, begin, commit, undo, redo, reset,
    canUndo: state.past.length > 0, canRedo: state.future.length > 0,
  };
}
