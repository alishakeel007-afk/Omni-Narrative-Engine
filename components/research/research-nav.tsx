"use client";
import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";

const links = [["/research", "Overview"], ["/research/story-quality", "Story quality"], ["/research/identity", "Character identity"], ["/research/results", "Experimental results"]] as const;
export function ResearchNav() {
  const current = usePathname();
  return <nav className="research-nav" aria-label="Research Lab sections">{links.map(([href, label]) => <Link key={href} href={href as Route} aria-current={current === href ? "page" : undefined} className={current === href ? "active" : ""}>{label}</Link>)}</nav>;
}
