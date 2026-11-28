import type { Metadata } from "next";
import { ForecastTabs } from "./ForecastTabs";

export const metadata: Metadata = {
  title: "Forecast",
  description: "The base case every page that looks ahead runs on: drivers and your plan (pay by year, children, a home, a partner stopping) in, a month-by-month path out; Scenarios beside it",
};

export const dynamic = "force-dynamic";

export default function ForecastPage() {
  const requiresApiSecret = Boolean(process.env.API_SECRET);
  return <ForecastTabs requiresApiSecret={requiresApiSecret} />;
}
