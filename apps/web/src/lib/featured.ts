import { testnet } from "@lookthrough/core";
import { parseReport } from "./publishedReport";

// bundled, so showing it needs no network
const reports = import.meta.glob<string>("../../../../deployments/evidence/*.report.json", { query: "?raw", import: "default", eager: true });
const file = Object.entries(reports).find(([path]) => path.endsWith(`/${testnet.featuredDistribution}.report.json`));

export const featured = file && parseReport(file[1]);
