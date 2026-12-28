import {
  Html,
  Head,
  Preview,
  Body,
  Container,
  Section,
  Row,
  Column,
  Heading,
  Text,
  Button,
  Hr,
} from "react-email";
import EmailBanner from "./EmailBanner";
import { getTranslator } from "../utils/i18n";
import type { Locale } from "../validations";

export interface VerifyEmailProps {
  locale: Locale;
  username: string;
  toEmail: string;
  ctaUrl: string;
}

const VerifyEmail = ({
  locale,
  username,
  toEmail,
  ctaUrl,
}: VerifyEmailProps) => {
  const t = getTranslator(locale, "Email");
  const tVerify = getTranslator(locale, "VerifyEmail");

  return (
    <Html lang={locale}>
      <Head />
      <Preview>{tVerify("title")}</Preview>

      <Body
        style={{
          backgroundColor: "#f4f4f5",
          fontFamily:
            "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
          margin: 0,
          padding: 0,
        }}
      >
        <Container
          style={{
            maxWidth: 600,
            margin: "32px auto",
            backgroundColor: "#ffffff",
            borderRadius: 12,
            overflow: "hidden",
            border: "1px solid #e4e4e7",
          }}
        >
          <Section style={{ padding: "32px 32px 24px" }}>
            <Text
              style={{
                display: "inline-block",
                backgroundColor: "#EEF3EE",
                color: "#3F5741",
                fontSize: 12,
                fontWeight: 600,
                padding: "4px 12px",
                borderRadius: 999,
                margin: "0 0 20px",
              }}
            >
              {tVerify("badge")}
            </Text>

            <Heading
              as="h1"
              style={{
                fontSize: 22,
                fontWeight: 500,
                color: "#111827",
                margin: "0 0 12px",
                lineHeight: 1.3,
              }}
            >
              {tVerify("title")}
            </Heading>

            <Text
              style={{
                fontSize: 15,
                color: "#6b7280",
                lineHeight: 1.7,
                margin: "0 0 24px",
              }}
            >
              {t("greeting", { name: username })}
              <br />
              {tVerify("content", { email: toEmail })}
            </Text>

            <Row>
              <Column align="center">
                <Button
                  href={ctaUrl}
                  style={{
                    backgroundColor: "#5F7A61",
                    color: "#ffffff",
                    padding: "14px 32px",
                    borderRadius: 8,
                    fontSize: 15,
                    fontWeight: 500,
                    textDecoration: "none",
                    display: "inline-block",
                  }}
                >
                  {tVerify("cta")}
                </Button>
              </Column>
            </Row>
          </Section>

          <Hr style={{ borderColor: "#e5e7eb", margin: "0 32px" }} />

          <Section style={{ padding: "16px 32px 24px" }}>
            <Text
              style={{
                fontSize: 13,
                color: "#9ca3af",
                lineHeight: 1.7,
                margin: 0,
              }}
            >
              {tVerify("notYou")}
              <br />
              {t("footerNotice", { email: toEmail })}
            </Text>
          </Section>

          <EmailBanner />
        </Container>
      </Body>
    </Html>
  );
};

export default VerifyEmail;
