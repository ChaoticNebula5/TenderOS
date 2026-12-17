import { useRef } from "react";
import { SkeletonLines } from "../components/ui/SkeletonLines";
import { TableScroll } from "../components/ui/TableScroll";
import { roleWords } from "../format/role";
import { LoadFailure } from "./LoadFailure";
import { decides, whoStartsABid } from "./roleFacts";
import type { RoleTable } from "./useRoleTable";

// What each role can do, from the api's own table (roleFacts.ts). Everyone in
// the organisation sees it.
export function RolesSection({ table: { roles, failed, read } }: { table: RoleTable }) {
  const heading = useRef<HTMLHeadingElement>(null);
  const startsABid = roles === null ? null : whoStartsABid(roles);
  return (
    <section aria-busy={roles === null && !failed}>
      <h2 ref={heading} tabIndex={-1}>
        What each role can do
      </h2>
      <p className="organisation__lead">
        Everyone reads every bid. Roles decide who confirms each review, and who sees pricing and
        people&apos;s contact details. {startsABid !== null && <>{startsABid} </>}One person holds
        one role here.
      </p>
      {roles === null &&
        (failed ? (
          <LoadFailure words="The roles could not be loaded." onRetry={read} focusAfter={heading} />
        ) : (
          <SkeletonLines lines={5} />
        ))}
      {roles !== null && (
        <TableScroll label="What each role can do">
          <table className="roles">
            <thead>
              <tr>
                <th scope="col">Role</th>
                <th scope="col">Can decide</th>
                <th scope="col">Pricing</th>
                <th scope="col">Contact details</th>
              </tr>
            </thead>
            <tbody>
              {roles.map((one) => (
                <tr key={one.role}>
                  <th scope="row">{roleWords(one.role)}</th>
                  <td>{decides(one)}</td>
                  <td>{one.actions.includes("view_pricing") ? "Yes" : "No"}</td>
                  <td>{one.actions.includes("view_personal_details") ? "Yes" : "No"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
      )}
    </section>
  );
}
