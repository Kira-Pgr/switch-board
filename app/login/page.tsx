import LoginForm from "./login-form";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string }>;
}) {
  const params = await searchParams;
  const requestedNext = params.next;
  const nextPath =
    requestedNext &&
    requestedNext.startsWith("/") &&
    !requestedNext.startsWith("//")
      ? requestedNext
      : "/";

  return (
    <main className="authShell">
      <div className="ambient ambient--left" />
      <div className="ambient ambient--right" />

      <section className="authPanel">
        <div className="authCopy">
          <p className="eyebrow">Protected Access</p>
          <h1>Switchboard</h1>
          <p>
            The app and its server routes are gated behind a fixed operator login, so
            the decision UI stays private and the Anthropic key remains server-side.
          </p>
        </div>

        <LoginForm nextPath={nextPath} />
      </section>
    </main>
  );
}
