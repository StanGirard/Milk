import { parse } from "acorn";
import { ancestor } from "acorn-walk";

// Parse the same strict function body used by the worker. Static feedback
// helps authors, confinement is enforced independently by the interpreter.
export function scriptIssue(code: string) {
  try {
    const program = parse('(function(data, rows, now, today, timezone) { "use strict";\n' + code + "\n})", {
      ecmaVersion: "latest", locations: true,
    });
    const statement = program.body[0];
    if (program.body.length !== 1 || statement?.type !== "ExpressionStatement" ||
        statement.expression.type !== "FunctionExpression") return "Write a single JavaScript function body.";
    let returns = false;
    let unsupported = false;
    ancestor(statement.expression.body, {
      ReturnStatement(node, _state, nodes) {
        if (node.argument && !nodes.some(n => n.type === "FunctionDeclaration" || n.type === "FunctionExpression" ||
            n.type === "ArrowFunctionExpression")) returns = true;
      },
      ImportExpression() { unsupported = true; },
      AwaitExpression() { unsupported = true; },
      Function(node) { if (node.async || node.generator) unsupported = true; },
    });
    if (unsupported) return "Use synchronous JavaScript without imports. Select an API or a table as the source.";
    if (!returns) return "Return an object with the columns of the report table, e.g. return { total: rows.length }.";
  } catch (error) {
    const line = (error as { loc?: { line: number } }).loc?.line;
    return "Invalid JavaScript" + (line ? " at line " + Math.min(code.split("\n").length, Math.max(1, line - 1)) : "") + ".";
  }
}
