import { getTranslations, setRequestLocale } from "next-intl/server";
import { toLocale } from "@/i18n/routing";
import { donationWallet } from "@/lib/donationWallet";
import DonationWallet from "./DonationWallet";
import SupportHeroArt from "./SupportHeroArt";

const donationUses = [
  { key: "useOperations", color: "bg-megaweave-yellow" },
  { key: "useFeatures", color: "bg-megaweave-blue" },
  { key: "useCommunity", color: "bg-megaweave-red-dark" },
] as const;

export default async function SupportPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(toLocale(locale));
  const t = await getTranslations("Support");
  const br = () => <br />;
  // Line breaks the design only wants once the column is wide enough.
  const wideBr = () => <br className="hidden md:inline" />;

  return (
    <>
      <div className="fixed inset-0 -z-10 bg-primary-5" />
      <main className="mx-auto max-w-[1200px] px-6 pb-14 pt-24 font-ddin text-primary md:px-12 md:pb-24 md:pt-32">
        <section className="grid items-center gap-10 md:grid-cols-[1.25fr_1fr] md:gap-16">
          <div>
            <p className="mb-5 text-[13px] tracking-[2px] md:text-[15px]">
              {t("hero.eyebrow")}
            </p>
            <h1 className="mb-6 text-[44px] font-extrabold leading-[1.18] tracking-[-1px] md:text-[66px] md:tracking-[-2px]">
              {t.rich("hero.title", {
                br,
                accent: (chunks) => (
                  <span className="text-megaweave-blue">{chunks}</span>
                ),
              })}
            </h1>
            <p className="max-w-[510px] text-base leading-[1.9] text-primary-75 md:text-[17px]">
              {t.rich("hero.body", { br: wideBr })}
            </p>
          </div>
          <SupportHeroArt />
        </section>

        <section className="mt-9 grid items-start gap-7 rounded-[27px] bg-white px-5 py-6 md:mt-20 md:grid-cols-[1fr_1.05fr] md:gap-14 md:rounded-[36px] md:p-10">
          <div>
            <p className="mb-4 text-sm tracking-[1.2px] text-primary-75">
              {t("pitch.tag")}
            </p>
            <h2 className="mb-4 text-[27px] font-bold leading-[1.4] md:text-[32px]">
              {t.rich("pitch.heading", { br })}
            </h2>
            <p className="leading-[1.9] text-primary-75">{t("pitch.body")}</p>
            <ul aria-label={t("pitch.usesLabel")} className="mt-7">
              {donationUses.map(({ key, color }) => (
                <li key={key} className="flex items-center gap-3 py-2.5">
                  <span
                    className={`h-[15px] w-[15px] shrink-0 rounded-full ${color}`}
                  />
                  {t(`pitch.${key}`)}
                </li>
              ))}
            </ul>
          </div>
          <DonationWallet wallet={donationWallet} />
        </section>

        <section className="mt-9 text-center md:mt-14">
          <h2 className="mb-2.5 text-[21px] font-bold md:text-[25px]">
            {t("thanks.heading")}
          </h2>
          <p className="mx-auto max-w-[560px] text-[15px] leading-[1.9] text-primary-75">
            {t.rich("thanks.body", { br: wideBr })}
          </p>
        </section>
      </main>
    </>
  );
}
