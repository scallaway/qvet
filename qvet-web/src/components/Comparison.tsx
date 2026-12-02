import Alert from "@mui/material/Alert";
import Box from "@mui/material/Box";
import Paper from "@mui/material/Paper";
import Skeleton from "@mui/material/Skeleton";
import Stack from "@mui/material/Stack";
import { useQuery } from "@tanstack/react-query";
import { Octokit } from "octokit";

import CommitSummary from "src/components/CommitSummary";
import useBaseSha from "src/hooks/useBaseSha";
import useConfig from "src/hooks/useConfig";
import useOctokit from "src/hooks/useOctokit";
import useOwnerRepo from "src/hooks/useOwnerRepo";
import useProdTag from "src/hooks/useProdTag";
import { OwnerRepo, CommitComparison } from "src/octokitHelpers";
import { Repository } from "src/octokitHelpers";

export default function Comparison({
  repo,
}: {
  repo: Repository;
}): React.ReactElement {
  const octokit = useOctokit();
  const ownerRepo = useOwnerRepo();
  const baseSha = useBaseSha();
  const prodTag = useProdTag();
  const config = useConfig();

  const comparison = useQuery({
    queryKey: [
      "getComparison",
      {
        ownerRepo: ownerRepo.data,
        baseSha: baseSha.data,
        prodSha: prodTag.data?.commit.sha,
      },
    ],
    queryFn: () =>
      getCommitComparison(
        octokit!,
        ownerRepo.data!,
        baseSha.data!,
        prodTag.data!.commit.sha,
      ),
    enabled: !!octokit && !!ownerRepo.data && !!baseSha.data && !!prodTag.data,
    // default branch should not be rewritten, this will not go out of date
    // unless the refs are updated
    staleTime: Infinity,
    retry: (failureCount, error) =>
      !(error instanceof IncompleteComparisonError) && failureCount < 3,
  });

  return (
    <>
      <Paper elevation={3}>
        <Box padding={2}>
          {prodTag.data === null ? (
            <Alert severity="info">No previous prod release</Alert>
          ) : comparison.isError || config.isError ? (
            <Alert severity="error">
              Error loading comparison:{" "}
              {errorMessage(comparison.error ?? config.error)}
            </Alert>
          ) : comparison.isLoading || config.isLoading ? (
            <Stack spacing={1}>
              {Array.from(Array(4)).map((_value, index) => (
                <Skeleton
                  key={index}
                  variant="rounded"
                  width={920}
                  height={60}
                />
              ))}
            </Stack>
          ) : (
            <CommitSummary
              comparison={comparison.data}
              config={config.data}
              repo={repo}
            />
          )}
        </Box>
      </Paper>
    </>
  );
}

const COMPARE_PAGE_SIZE = 100;

// Retrying can't fix GitHub truncating the comparison, it only delays the error.
class IncompleteComparisonError extends Error {}

async function getCommitComparison(
  octokit: Octokit,
  ownerRepo: OwnerRepo,
  baseSha: string,
  prodSha: string,
): Promise<CommitComparison> {
  // Unpaginated, compare returns only the newest 250 commits. Each page is a
  // slow server-side compare, so fetch the rest in parallel once page 1 gives
  // the total. Pages are oldest first, so concatenating keeps the order.
  const getPage = async (page: number): Promise<CommitComparison> => {
    const { data } = await octokit.request(
      "GET /repos/{owner}/{repo}/compare/{basehead}",
      {
        ...ownerRepo,
        basehead: `${prodSha}...${baseSha}`,
        per_page: COMPARE_PAGE_SIZE,
        page,
      },
    );
    return data;
  };
  const first = await getPage(1);
  const pageCount = Math.ceil(first.total_commits / COMPARE_PAGE_SIZE);
  const rest = await Promise.all(
    Array.from({ length: pageCount - 1 }, (_value, index) =>
      getPage(index + 2),
    ),
  );
  const commits = [first, ...rest].flatMap((page) => page.commits);
  if (commits.length !== first.total_commits) {
    throw new IncompleteComparisonError(
      `Loaded ${commits.length} of ${first.total_commits} commits in the comparison`,
    );
  }
  return { ...first, commits };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
