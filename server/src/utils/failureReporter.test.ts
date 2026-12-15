import { reportFailure, setFailureReporter } from "./failureReporter";

afterEach(() => {
  setFailureReporter(undefined);
  jest.restoreAllMocks();
});

it("logs one structured line and forwards the failure to the registered reporter", () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const reporter = jest.fn();
  const error = new Error("Redis unavailable");
  const context = { queue: "post-image", postId: 42 };
  setFailureReporter(reporter);

  reportFailure("QUEUE_ENQUEUE_FAILED", error, context);

  expect(log).toHaveBeenCalledTimes(1);
  const [line] = log.mock.calls[0];
  expect(line).toMatch(/^\[QUEUE_ENQUEUE_FAILED\] /);
  expect(JSON.parse(line.slice(line.indexOf(" ") + 1))).toMatchObject({
    context,
    error: { message: "Redis unavailable" },
  });
  expect(reporter).toHaveBeenCalledWith("QUEUE_ENQUEUE_FAILED", error, context);
});

it("logs without requiring a reporter and allows unregistering it", () => {
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  const reporter = jest.fn();
  setFailureReporter(reporter);
  setFailureReporter(undefined);

  expect(() => reportFailure("QUEUE_JOB_FAILED", "failed", {})).not.toThrow();
  expect(log).toHaveBeenCalledTimes(1);
  expect(reporter).not.toHaveBeenCalled();
});

it("keeps a throwing reporter from breaking the caller", () => {
  jest.spyOn(console, "error").mockImplementation(() => {});
  setFailureReporter(() => {
    throw new Error("alert channel unavailable");
  });

  expect(() =>
    reportFailure("QUEUE_JOB_FAILED", new Error("job failed"), {}),
  ).not.toThrow();
});
