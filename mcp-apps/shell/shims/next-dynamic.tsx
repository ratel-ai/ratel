/**
 * next/dynamic inside a view (aliased by scripts/build.mts).
 *
 * A view is one script with nothing to fetch, so esbuild inlines the module a
 * console component loads on demand; this keeps the call working as
 * React.lazy, with the same `loading` placeholder while the module resolves.
 */
import { type ComponentType, lazy, Suspense } from "react";

type Loaded<P> = ComponentType<P> | { default: ComponentType<P> };

interface DynamicOptions {
  loading?: ComponentType<{ isLoading?: boolean; pastDelay?: boolean; error?: Error | null }>;
  ssr?: boolean;
}

export default function dynamic<P extends object>(
  loader: () => Promise<Loaded<P>>,
  options: DynamicOptions = {},
): ComponentType<P> {
  const Lazy = lazy(() =>
    loader().then((loaded) => ({ default: "default" in loaded ? loaded.default : loaded })),
  );
  const Loading = options.loading;
  // biome-ignore lint/correctness/noComponentHookFactories: called once per module, at its top level, as next/dynamic is.
  function Dynamic(props: P) {
    const element = <Lazy {...props} />;
    return Loading ? (
      <Suspense fallback={<Loading isLoading pastDelay error={null} />}>{element}</Suspense>
    ) : (
      element
    );
  }
  return Dynamic;
}
