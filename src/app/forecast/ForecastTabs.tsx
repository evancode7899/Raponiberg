"use client";

import { Tabs, useTabParam } from "@/components/ui/kit";
import { ForecastClient } from "./ForecastClient";
import { ScenariosClient } from "./ScenariosClient";

const TABS = ["forecast", "scenarios"] as const;

/**
 * Forecast: the main view is the base case (drivers and the plan laid on them, the path every
 * page that looks ahead reads); Scenarios is the alternate view, other whole plans beside it.
 */
export function ForecastTabs({ requiresApiSecret }: { requiresApiSecret: boolean }) {
  const [tab, setTab] = useTabParam(TABS, "forecast");
  return (
    <>
      <Tabs
        tabs={[
          { id: "forecast", label: "Forecast" },
          { id: "scenarios", label: "Scenarios" },
        ]}
        value={tab}
        onChange={setTab}
      />
      {tab === "forecast" ? <ForecastClient requiresApiSecret={requiresApiSecret} /> : <ScenariosClient requiresApiSecret={requiresApiSecret} onEditBase={() => setTab("forecast")} />}
    </>
  );
}
