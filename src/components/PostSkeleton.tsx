export default function PostSkeleton({ count = 3 }: { count?: number }) {
  return (
    <div aria-hidden="true">
      {Array.from({ length: count }, (_, item) => (
        <div key={item} className="-mx-4 border-b-[6px] border-black bg-[#0e121d] px-4 py-4">
          <div className="flex items-center gap-3">
            <div className="skeleton-shimmer h-11 w-11 shrink-0 rounded-full" />
            <div className="space-y-2">
              <div className="skeleton-shimmer h-3.5 w-32 rounded-full" />
              <div className="skeleton-shimmer h-3 w-20 rounded-full" />
            </div>
          </div>
          <div className="mt-5 space-y-2.5">
            <div className="skeleton-shimmer h-3.5 w-full rounded-full" />
            <div className="skeleton-shimmer h-3.5 w-11/12 rounded-full" />
            <div className="skeleton-shimmer h-3.5 w-3/5 rounded-full" />
          </div>
          <div className="mt-5 flex gap-6">
            <div className="skeleton-shimmer h-4 w-10 rounded-full" />
            <div className="skeleton-shimmer h-4 w-10 rounded-full" />
            <div className="skeleton-shimmer h-4 w-10 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  )
}
