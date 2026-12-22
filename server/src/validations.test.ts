import { SignupUserSchema } from "./validations";

describe("SignupUserSchema username", () => {
  const signup = (username: string) =>
    SignupUserSchema.safeParse({
      username,
      email: "user@example.com",
      password: "password-123",
    }).success;

  it("accepts a two-character name", () => {
    expect(signup("語歡")).toBe(true);
  });

  it("rejects a one-character name", () => {
    expect(signup("語")).toBe(false);
  });
});
