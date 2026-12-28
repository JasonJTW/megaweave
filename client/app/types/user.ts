export default interface User {
  userId: number;
  role: "admin" | "user" | "contributor";
  username: string;
  provider?: string;
  email: string;
  avatar_url?: string;
  avatar_key?: string;
  public_id: string;
  joined_at: string;
  /** "restricted" can't act towards others yet, "unverified" is only reminded (ADR 0017). */
  email_status?: "verified" | "unverified" | "restricted";
}
