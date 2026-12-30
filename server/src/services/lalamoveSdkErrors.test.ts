//* The real SDK against a fake Lalamove: what it throws depends on how the SDK words an answer
import { EventEmitter } from "node:events";
import https from "node:https";
import { describeError } from "../utils/errorLog";
import { requestLalamoveQuotation } from "./lalamove";

function lalamoveAnswers(status: number, body: object) {
  jest.spyOn(https, "request").mockImplementation(((
    _options: unknown,
    onResponse: (res: EventEmitter) => void,
  ) => {
    const res = Object.assign(new EventEmitter(), { statusCode: status });
    const req = Object.assign(new EventEmitter(), {
      write: jest.fn(),
      end: () => {
        onResponse(res);
        res.emit("data", JSON.stringify(body));
        res.emit("close");
      },
    });
    return req;
  }) as unknown as typeof https.request);
}

const stop = {
  coordinates: { lat: "25.0123", lng: "121.5123" },
  address: "秘密路 1 號",
};

beforeEach(() => {
  process.env.LALAMOVE_API_KEY = "test-key";
  process.env.LALAMOVE_API_SECRET = "test-secret";
  jest.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

it.each([
  [
    422,
    {
      id: "ERR_INVALID_FIELD",
      detail: "/data/stops/0/address",
      message: "秘密路 1 號 is unknown",
    },
    "Lalamove refused stops/0/address",
  ],
  [
    400,
    { id: "ERR_OUT", message: "秘密路 1 號 is out of the service area" },
    "Lalamove refused (message withheld)",
  ],
  [
    429,
    { id: "ERR_TOO_MANY" },
    "You need to calm down. You hit the rate limit.",
  ],
])(
  "an answer %i is logged without the address in it",
  async (status, error, expected) => {
    lalamoveAnswers(status, { errors: [error] });

    const failure: unknown = await requestLalamoveQuotation({
      serviceType: "MOTORCYCLE",
      stops: [stop, stop],
    }).catch((reason: unknown) => reason);

    const logged = describeError("e", failure);
    expect(logged.error).toContain(`Error: ${expected}`);
    expect(JSON.stringify(logged)).not.toContain("秘密路");
  },
);
