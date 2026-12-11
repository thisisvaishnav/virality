import type { ReactNode } from "react";

export interface DataTableColumn<T> {
  key: string;
  header: ReactNode;
  align?: "left" | "right" | "center";
  numeric?: boolean;
  cell: (row: T, index: number) => ReactNode;
  headerClassName?: string;
  cellClassName?: string;
}

export interface DataTableProps<T> {
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T, index: number) => string;
  caption?: string;
  scrollRegionLabel?: string;
  emptyState?: ReactNode;
  testId?: string;
  className?: string;
}

export function DataTable<T>({
  columns,
  rows,
  getRowKey,
  caption,
  scrollRegionLabel,
  emptyState,
  testId,
  className
}: DataTableProps<T>) {
  if (rows.length === 0 && emptyState) {
    return <>{emptyState}</>;
  }

  return (
    <div
      className={["skeuo-well", "sv-table-wrap", className ?? ""].filter(Boolean).join(" ")}
      tabIndex={scrollRegionLabel ? 0 : undefined}
      role={scrollRegionLabel ? "region" : undefined}
      aria-label={scrollRegionLabel}
    >
      <table className="sv-table" data-testid={testId}>
        {caption ? <caption className="sv-sr-only">{caption}</caption> : null}
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={[
                  col.align ? `sv-align-${col.align}` : "",
                  col.headerClassName ?? ""
                ]
                  .filter(Boolean)
                  .join(" ")}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={getRowKey(row, index)}>
              {columns.map((col) => (
                <td
                  key={col.key}
                  className={[
                    col.align ? `sv-align-${col.align}` : "",
                    col.numeric ? "sv-tabular" : "",
                    col.cellClassName ?? ""
                  ]
                    .filter(Boolean)
                    .join(" ")}
                >
                  {col.cell(row, index)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
