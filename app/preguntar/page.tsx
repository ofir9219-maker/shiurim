import AgentChat from "../../components/agent/AgentChat";

export const dynamic = "force-dynamic";
export const metadata = { title: "Preguntar" };

/** The site-wide AI chat (plans, reads sources in parallel, verified citations). */
export default async function Preguntar({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const sp = await searchParams;
  return (
    <>
      <section className="home-hero" aria-labelledby="hero-title">
        <span className="eyebrow">Preguntar</span>
        <h1 id="hero-title" className="hero-title" dir="rtl" lang="he">ברכות שר לשמחה</h1>
        <p className="lead">Pregunta lo que quieras: la respuesta se arma con las clases y los maamarim del sitio, con citas verificadas que te llevan al pasaje o al segundo exacto del audio.</p>
      </section>
      <AgentChat initialQuestion={typeof sp.q === "string" ? sp.q.slice(0, 500) : undefined} />
    </>
  );
}
