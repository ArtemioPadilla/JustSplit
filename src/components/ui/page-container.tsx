import * as React from 'react';

import { cn } from '@/lib/utils';

// PageContainer — the one gutter + max-width every route island's content sits in, so a page does not
// shift sideways when its static fallback (same classes) is replaced by the hydrated island (plan B21g).
function PageContainer({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-page-container=""
      className={cn('mx-auto flex w-full max-w-3xl flex-col px-4 py-10', className)}
      {...props}
    />
  );
}

export { PageContainer };
