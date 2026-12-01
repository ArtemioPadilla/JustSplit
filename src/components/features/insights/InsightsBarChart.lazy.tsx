import { BarChart } from '@/components/ui/charts';

export interface InsightsBarChartProps {
  data: { label: string; amount: number }[];
  ariaLabel: string;
}

/**
 * The only module of the insights page that imports the Recharts wrappers (B8a). `InsightsIsland` reaches it
 * through `React.lazy(() => import(...))`, so Recharts stays out of the page's static graph (`check:charts-bundle`).
 * One bar series, no animation (the wrapper turns it off, which also covers `prefers-reduced-motion`).
 */
export default function InsightsBarChart({ data, ariaLabel }: InsightsBarChartProps) {
  return <BarChart data={data} index="label" series={['amount']} ariaLabel={ariaLabel} />;
}
