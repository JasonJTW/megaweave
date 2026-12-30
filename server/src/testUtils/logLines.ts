/** The lines that the code under test logs: `jest.mock("pino", () => jest.requireActual("<path>/testUtils/logLines").pinoMock)`. */
export const logLines: Record<string, unknown>[] = [];

const write = (level: string) => (line: object) =>
  logLines.push({ level, ...line });

export const pinoMock = Object.assign(
  () => ({ info: write("info"), warn: write("warn"), error: write("error") }),
  { stdTimeFunctions: {}, destination: () => {}, multistream: () => {} },
);
