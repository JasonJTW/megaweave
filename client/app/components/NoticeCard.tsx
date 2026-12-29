import type { ReactNode } from "react";

/** The card in the middle of a page that has one thing to say or ask. */
export default function NoticeCard({
  title,
  children,
}: {
  /** Read out when it changes. */
  title: string;
  children?: ReactNode;
}) {
  return (
    <main className="flex min-h-[70vh] items-center justify-center px-4 font-ddin">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 text-center text-megaweave-forest-dark shadow-sm">
        <div role="status">
          <h1 className="mb-3 text-2xl font-bold">{title}</h1>
        </div>
        {children}
      </div>
    </main>
  );
}

/** For the link that leads on from the card. */
export const noticeActionClass =
  "inline-block rounded-full bg-primary px-5 py-2.5 font-semibold text-white transition hover:bg-primary/90";
