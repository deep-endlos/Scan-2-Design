import type {
  ValidationReport as Report,
  VersionValidation,
} from "@scan-design/shared";

type Issue = Report["issues"][number];

export function ValidationReport({
  validation,
  onIssue,
}: {
  validation: VersionValidation;
  onIssue: (issue: Issue) => void;
}) {
  const errors = validation.report.issues.filter(
    (issue) => issue.severity === "error",
  ).length;
  const warnings = validation.report.issues.filter(
    (issue) => issue.severity === "warning",
  ).length;

  return (
    <section
      className="panel validation-report"
      aria-labelledby={`report-${validation.stage}`}
    >
      <div className="section-heading">
        <h2 id={`report-${validation.stage}`}>
          {validation.stage === "final"
            ? "Final validation"
            : "Layout validation"}
        </h2>
        <span className={validation.report.passed ? "badge good" : "badge bad"}>
          {validation.report.passed ? "Passed" : "Corrections required"}
        </span>
      </div>
      <p>
        Version {validation.version} · {errors}{" "}
        {errors === 1 ? "error" : "errors"} · {warnings}{" "}
        {warnings === 1 ? "warning" : "warnings"}
      </p>
      {validation.report.issues.length > 0 && (
        <ul className="issue-list">
          {validation.report.issues.map((issue, index) => (
            <li key={`${issue.code}:${index}`}>
              <span
                className={issue.severity === "error" ? "badge bad" : "badge"}
              >
                {issue.severity}
              </span>
              {issue.ref || issue.point ? (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => onIssue(issue)}
                >
                  {issue.message}
                </button>
              ) : (
                <span>{issue.message}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
