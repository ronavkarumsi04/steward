"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { StewardMark } from "@/components/brand";
import { Icon } from "@/components/icons";
import type { CompanySceneInput, createCompanyScene } from "./company-scene";
import s from "./immersive-home.module.css";

const TEAM = [
  { name: "Research", title: "Find the signal.", detail: "Turn questions into research, with sources kept alongside the findings.", task: "Research a new market", output: "Sources & findings" },
  { name: "Engineering", title: "Build what comes next.", detail: "Give engineering work a goal, a plan and boundaries for execution.", task: "Plan a product improvement", output: "Plan & implementation" },
  { name: "Marketing", title: "Make the story matter.", detail: "Move from company context to a considered campaign, ready for review.", task: "Prepare a launch campaign", output: "Campaign draft" },
  { name: "Sales", title: "Start the right conversation.", detail: "Prepare outreach around your company context. Review before it goes out.", task: "Prepare customer outreach", output: "Outreach for review" },
  { name: "Support", title: "Keep people moving.", detail: "Bring company knowledge into support work, with a record of each step.", task: "Draft a customer response", output: "Response & context" },
  { name: "Finance", title: "Know where things stand.", detail: "Bring financial questions into a workflow with evidence you can inspect.", task: "Review operating costs", output: "Analysis & evidence" },
] as const;

const STEPS = ["Delegate", "Plan", "Decide", "Inspect"] as const;
const EXAMPLE = [
  { heading: "An outcome. Not another prompt.", copy: "Research a new market and prepare an outreach draft. Keep the sources. Ask me before anything is sent.", status: "Your instruction", action: "See the plan" },
  { heading: "Context becomes a plan.", copy: "Research the market, collect supporting sources, then prepare a draft. The proposed external action waits for your review.", status: "Plan prepared", action: "Review the approval" },
  { heading: "This part is still your call.", copy: "The outreach draft and its sources are ready to review. In this example, sending requires your approval.", status: "Waiting for your decision", action: "Approve example" },
  { heading: "The work has a paper trail.", copy: "Your example decision is recorded. In Steward, plans, model calls, tool calls, approvals and costs stay with the run.", status: "Example decision recorded", action: "Start again" },
] as const;

function CompanySculpture({ active }: { active: number }) {
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createCompanyScene> | null>(null);
  const input = useRef<CompanySceneInput>({ x: 0, y: 0, scroll: 0, active, motion: true });
  const [state, setState] = useState("loading");
  const [paused, setPaused] = useState(false);
  const [reduced, setReduced] = useState(false);

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => setReduced(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    if (!canvas.current || !stage.current) return;
    let cancelled = false;
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      observer.disconnect();
      void import("./company-scene").then(({ createCompanyScene: create }) => {
        if (cancelled || !canvas.current) return;
        try {
          scene.current = create(canvas.current, () => {
            scene.current?.dispose();
            scene.current = null;
            setState("unavailable");
          });
          scene.current.update({ ...input.current, motion: input.current.motion && !window.matchMedia("(prefers-reduced-motion: reduce)").matches });
          setState("ready");
        } catch {
          setState("unavailable");
        }
      }).catch(() => { if (!cancelled) setState("unavailable"); });
    }, { rootMargin: "160px" });
    observer.observe(stage.current);
    return () => { cancelled = true; observer.disconnect(); scene.current?.dispose(); scene.current = null; };
  }, []);

  useEffect(() => {
    const motion = !paused && !reduced;
    input.current = { ...input.current, active, motion, x: 0, y: 0, scroll: 0 };
    scene.current?.update(input.current);
    if (!motion) return;
    const onScroll = () => {
      const top = stage.current?.getBoundingClientRect().top ?? 0;
      input.current = { ...input.current, scroll: Math.max(0, Math.min(1, -top / window.innerHeight)) };
      scene.current?.update(input.current);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [active, paused, reduced]);

  return <div className={s.sculpture} ref={stage} data-scene-state={state}
    onPointerMove={(event) => {
      if (paused || reduced || event.pointerType === "touch") return;
      const rect = event.currentTarget.getBoundingClientRect();
      input.current = { ...input.current, x: (event.clientX - rect.left) / rect.width * 2 - 1, y: (event.clientY - rect.top) / rect.height * 2 - 1 };
      scene.current?.update(input.current);
    }}
    onPointerLeave={() => { input.current = { ...input.current, x: 0, y: 0 }; scene.current?.update(input.current); }}>
    <div className={s.orbitGrid} aria-hidden="true" />
    <svg className={s.sceneFallback} viewBox="0 0 600 600" aria-hidden="true">
      <ellipse cx="300" cy="520" rx="150" ry="14" fill="#c9d3bd" opacity=".4" />
      <g fill="none" strokeWidth="28"><ellipse cx="300" cy="290" rx="160" ry="95" stroke="#3e6e51" transform="rotate(-40 300 290)" /><ellipse cx="300" cy="290" rx="160" ry="95" stroke="#a4bea1" transform="rotate(60 300 290)" /><ellipse cx="300" cy="290" rx="160" ry="95" stroke="#d2c89e" transform="rotate(10 300 290)" /></g>
      <path d="m300 232 50 29v58l-50 29-50-29v-58Z" fill="#b79b52" /><path d="m250 261 50 29 50-29M300 290v58" fill="none" stroke="#f8e7ac" strokeWidth="2" />
    </svg>
    <canvas ref={canvas} className={s.canvas} aria-hidden="true" />
    <div className={s.sceneLabel} aria-hidden="true"><StewardMark size={16} /><span>Shared company context</span></div>
    <div className={s.sceneBottom}><span>{state === "unavailable" ? "Static view · 3D unavailable" : "An illustrated company in motion"}</span><button type="button" onClick={() => setPaused(!paused)} disabled={reduced} aria-pressed={paused || reduced}>{reduced ? "Reduced motion" : paused ? "Resume motion" : "Pause motion"}</button></div>
  </div>;
}

function WorkflowExample() {
  const [step, setStep] = useState(0);
  const [approved, setApproved] = useState(false);
  const current = step === 2 && approved ? {
    heading: "Your decision is on record.",
    copy: "You approved this example action. Your decision stays with the work; there is nothing else to approve.",
    status: "Example approved",
    action: "Inspect the record",
  } : step === 3 && !approved ? {
    heading: "A record, not an assumption.",
    copy: "No decision has been made in this example. Review the proposed action before recording an approval.",
    status: "No decision recorded",
    action: "Review the approval",
  } : EXAMPLE[step]!;
  const advance = () => {
    if (step === 2) {
      setApproved(true);
      setStep(3);
    } else if (step === 3 && !approved) {
      setStep(2);
    } else if (step === 3) {
      setApproved(false);
      setStep(0);
    } else setStep(step + 1);
  };
  return <div className={s.example}>
    <div className={s.exampleTop}><span>Interactive example</span><span>No real actions</span></div>
    <div className={s.stepNav} role="group" aria-label="Explore the example workflow">{STEPS.map((label, index) => <button type="button" key={label} aria-pressed={step === index} onClick={() => setStep(index)}><span>{index + 1}</span>{label}</button>)}</div>
    <div className={s.exampleBody} aria-live="polite" aria-atomic="true"><p className={s.exampleStatus}><span />{current.status}</p><h3>{current.heading}</h3><p>{current.copy}</p><div className={s.exampleArtifact}>{step === 0 ? <><span>Goal</span><strong>Explore a new market</strong><span>Boundary</span><strong>Ask before sending</strong></> : step === 1 ? <><span>Research</span><strong>Gather sources</strong><span>Outreach</span><strong>Prepare a draft</strong></> : step === 2 ? <><span>Proposed action</span><strong>Send outreach</strong><span>{approved ? "Decision" : "Policy"}</span><strong>{approved ? "Example approved" : "Approval required"}</strong></> : <><span>Decision</span><strong>{approved ? "Example approved" : "Not yet made"}</strong><span>Evidence</span><strong>{approved ? "Kept with the work" : "Awaiting your review"}</strong></>}</div></div>
    <button className={s.exampleAction} type="button" onClick={advance}>{current.action}<Icon.ArrowRight size={18} /></button>
    <noscript><p>Enable JavaScript to step through this illustration. Real workflows follow the same delegate, plan, approve and inspect loop.</p></noscript>
  </div>;
}

export function ImmersiveHome() {
  const [active, setActive] = useState(0);
  const role = TEAM[active]!;
  return <div className={s.home}>
    <a className={s.skip} href="#main">Skip to content</a>
    <header className={s.header}>
      <Link className={s.brand} href="/" aria-label="Steward home"><StewardMark size={30} />steward</Link>
      <nav aria-label="Main navigation"><Link href="#how-it-works">How it works</Link><Link href="/pilot">Assisted pilot</Link></nav>
      <div className={s.headerActions}><Link href="/login">Sign in</Link><Link className={s.smallCta} href="/pilot/waitlist">Request access<Icon.ArrowRight size={16} /></Link></div>
    </header>
    <main id="main">
      <section className={s.hero} aria-labelledby="hero-title">
        <div className={s.heroCopy}><h1 id="hero-title">A company<br />in <em>motion.</em><br /><span>You, in control.</span></h1><p>Give AI agents the work.<br />Keep the decisions that matter.</p></div>
        <div className={s.heroWorld}><CompanySculpture active={active} /><div className={s.roleCard} key={role.name}><span className={s.roleName}>{role.name} agent<Icon.ArrowRight size={16} /></span><strong>{role.title}</strong><span>{role.output}</span></div><span className={s.pointerHint} aria-hidden="true">Move your cursor. Shift your perspective.</span></div>
        <div className={s.heroEntry}><p className={s.heroDetail}>Your team, tools and company context. Moving together in one accountable workspace.</p><div className={s.heroActions}><Link className={s.primary} href="/pilot/waitlist">Find your momentum<Icon.ArrowRight size={20} /></Link><a className={s.textLink} href="#how-it-works">See it in action<span aria-hidden="true">↓</span></a></div><p className={s.accessNote}>Invitation-only. Human-led setup.</p></div>
        <div className={s.teamStrip} id="workspace"><div><span className={s.teamDot} /><p>One company.<br /><strong>A whole team behind it.</strong></p></div><div className={s.teamButtons} role="group" aria-label="Explore your agent team">{TEAM.map((item, index) => <button key={item.name} type="button" aria-pressed={active === index} onClick={() => setActive(index)}>{item.name}<span aria-hidden="true">↗</span></button>)}</div></div>
      </section>

      <section className={s.teamDetail} aria-label="Selected agent role"><div key={role.name}><span>{role.task}</span><p>{role.detail}</p></div><p>Different specialties.<br /><strong>The same company context.</strong></p></section>

      <div id="how"><section className={s.workflow} id="how-it-works" aria-labelledby="workflow-title"><div className={s.workflowCopy}><h2 id="workflow-title">Let the work move.<br /><em>Keep the authority.</em></h2><p>Not a black box. A clear line from the instruction you give to the decision you make.</p><ol><li><span>01</span><div><h3>Give it a direction.</h3><p>An outcome, your context and the boundaries.</p></div></li><li><span>02</span><div><h3>Let your team move.</h3><p>Agents plan and work within your policies.</p></div></li><li><span>03</span><div><h3>Stay in the right loop.</h3><p>Approve consequential steps. Inspect the evidence.</p></div></li></ol></div><WorkflowExample /></section></div>

      <section className={s.principles} aria-labelledby="principles-title"><h2 id="principles-title">More possibility.<br /><em>Not less oversight.</em></h2><div><article><span aria-hidden="true"><Icon.Check size={22} /></span><h3>Boundaries before action.</h3><p>Set autonomy, budgets and approval gates. Your policy defines how far the work can go.</p></article><article><span aria-hidden="true"><StewardMark size={22} /></span><h3>The evidence stays.</h3><p>Plans, model calls, tool calls, approvals and costs. A record you can inspect, not just an answer.</p></article><article><span aria-hidden="true"><Icon.ArrowRight size={22} /></span><h3>Your tools. Your keys.</h3><p>Connect your services and bring your own model providers. Keep the company context with the work.</p></article></div></section>

      <section className={s.closing} aria-labelledby="closing-title"><div className={s.closingMark} aria-hidden="true"><StewardMark size={120} /></div><h2 id="closing-title">Your next chapter.<br /><em>Already in motion.</em></h2><p>Start with an invitation-only assisted pilot.<br />A thoughtful first workflow. A team set up around you.</p><Link className={s.primary} href="/pilot/waitlist">Request access<Icon.ArrowRight size={20} /></Link><Link className={s.textLink} href="/pilot">What’s in the assisted pilot<Icon.ArrowRight size={16} /></Link></section>
    </main>
    <footer className={s.footer}><Link className={s.brand} href="/"><StewardMark size={26} />steward</Link><p>Work with momentum. Keep the authority.</p><nav aria-label="Footer"><Link href="/pricing">Pricing</Link><Link href="/legal">Trust &amp; legal</Link><Link href="/legal/privacy">Privacy</Link><Link href="/legal/support">Support</Link></nav><span>© {new Date().getFullYear()} Steward</span></footer>
  </div>;
}
