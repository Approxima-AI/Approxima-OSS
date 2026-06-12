import Link from "next/link";

export default function NotFound() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center px-6">
      <div className="text-center">
        <p className="text-7xl font-semibold tabular-nums text-primary/30 sm:text-8xl">
          404
        </p>
        <h1 className="mt-4 text-2xl font-medium text-foreground sm:text-3xl">
          Page not found
        </h1>
        <p className="mt-3 text-[15px] text-muted-foreground">
          This page doesn&apos;t exist or has been moved.
        </p>
      </div>

      <Link
        href="/"
        className="mt-8 inline-flex items-center gap-2 rounded-md bg-primary px-6 py-2.5 text-sm font-semibold text-white transition hover:bg-primary-light"
      >
        &larr; Go home
      </Link>
    </main>
  );
}
