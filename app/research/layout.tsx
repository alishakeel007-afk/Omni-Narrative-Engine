import { ResearchNav } from "@/components/research/research-nav";
import "./research.css";

export default function ResearchLayout({ children }: { children: React.ReactNode }) {
  return <div className="research-layout"><div className="research-shell"><ResearchNav /><main id="research-content">{children}</main><footer className="research-footer">OmniNarrative Research Lab · Public, curated research materials</footer></div></div>;
}
