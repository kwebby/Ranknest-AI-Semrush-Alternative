"use client";

/**
 * A windowed pager.
 *
 * Windowed because these grids are unbounded: a library of 300 templates would otherwise
 * render 15 page buttons and wrap the row.
 */
export function Pager({
  page,
  pageCount,
  onChange,
}: {
  page: number;
  pageCount: number;
  onChange: (p: number) => void;
}) {
  if (pageCount <= 1) return null;
  // Windowed so a library of 300 templates doesn't render 15 buttons.
  const window = 2;
  const nums: (number | "gap")[] = [];
  for (let i = 0; i < pageCount; i++) {
    if (i === 0 || i === pageCount - 1 || Math.abs(i - page) <= window) nums.push(i);
    else if (nums[nums.length - 1] !== "gap") nums.push("gap");
  }
  return (
    <div className="mt-4 flex items-center justify-center gap-1">
      <button
        onClick={() => onChange(Math.max(0, page - 1))}
        disabled={page === 0}
        className="rn-btn rn-btn-sm"
      >
        Previous
      </button>
      {nums.map((n, i) =>
        n === "gap" ? (
          <span key={`gap-${i}`} className="px-1 text-xs text-ink3">
            …
          </span>
        ) : (
          <button
            key={n}
            onClick={() => onChange(n)}
            aria-current={n === page ? "page" : undefined}
            className={`rn-btn rn-btn-sm min-w-7 px-2 ${n === page ? "border-acc bg-tint text-acc-ink hover:bg-tint" : "rn-btn-quiet"}`}
          >
            {n + 1}
          </button>
        ),
      )}
      <button
        onClick={() => onChange(Math.min(pageCount - 1, page + 1))}
        disabled={page === pageCount - 1}
        className="rn-btn rn-btn-sm"
      >
        Next
      </button>
    </div>
  );
}
