/**
 * One aid review: a refusal of aid, the criteria that were applied and what the
 * applicant chose to show. No parameters, no id in the URL: the assignment lives
 * in memory for this sitting, as every case does.
 *
 * The juror answers each criterion and then the question itself. There is no
 * free text, and nothing about who asked.
 */

import { Button } from '@oxy.so/bloom/button';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

import { ApiStateNotice } from '@/components/ApiStateNotice';
import { ChoiceRow } from '@/components/ChoiceRow';
import { EmptyState } from '@/components/EmptyState';
import { Panel, Screen } from '@/components/Screen';
import { WatermarkedMaterial } from '@/components/review/WatermarkedMaterial';
import { useActiveAidAssignment } from '@/lib/reviewer-api/active-aid-assignment';
import { useRecuseFromAidAssignment, useSubmitAidVote } from '@/lib/reviewer-api/queries';
import {
  AID_CRITERION_FINDINGS,
  AID_POSITIONS,
  RECUSAL_REASONS,
  type AidAssignmentPackage,
  type AidCriterionFinding,
  type AidPosition,
} from '@crowdsource.you/contracts';

export default function AidReviewScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const assignment = useActiveAidAssignment();
  const submit = useSubmitAidVote();
  const recuse = useRecuseFromAidAssignment();

  if (assignment) {
    return (
      <AidBallot
        key={assignment.assignmentId}
        assignment={assignment}
        submit={submit}
        recuse={recuse}
      />
    );
  }

  const done = submit.isSuccess ? 'submitted' : recuse.isSuccess ? 'recused' : 'none';
  return (
    <Screen title={t('aid.title')}>
      <Panel>
        <EmptyState
          art="assignments"
          title={t(`aid.${done}.title`)}
          description={t(`aid.${done}.body`)}
          action={
            <Button appearance="outline" tone="neutral" onPress={() => router.replace('/')}>
              {t('aid.back')}
            </Button>
          }
        />
      </Panel>
    </Screen>
  );
}

interface AidBallotProps {
  assignment: AidAssignmentPackage;
  submit: ReturnType<typeof useSubmitAidVote>;
  recuse: ReturnType<typeof useRecuseFromAidAssignment>;
}

function AidBallot({ assignment, submit, recuse }: AidBallotProps) {
  const { t } = useTranslation();
  const [findings, setFindings] = useState<Record<string, AidCriterionFinding>>({});
  const [position, setPosition] = useState<AidPosition | null>(null);
  const [stepping, setStepping] = useState(false);
  const complete = position !== null && assignment.criteria.every(({ ruleId }) => findings[ruleId]);

  const handleSubmit = () => {
    if (position === null) return;
    submit.mutate({
      assignmentId: assignment.assignmentId,
      vote: {
        position,
        criteria: assignment.criteria.map(({ ruleId }) => ({
          ruleId,
          finding: findings[ruleId] as AidCriterionFinding,
        })),
      },
    });
  };

  return (
    <Screen title={t('aid.title')}>
      <Panel description={t('aid.intro')} />

      <WatermarkedMaterial label={assignment.watermark}>
        <View className="gap-4">
          <Panel title={t('aid.denial')}>
            <Text className="text-base leading-6 text-foreground">{assignment.denial.reason}</Text>
          </Panel>
          {assignment.activity.length > 0 ? (
            <Panel title={t('aid.activity')}>
              {assignment.activity.map((entry) => (
                <Text key={entry.activityId} className="text-sm leading-5 text-foreground">
                  {entry.occurredOn ? `${entry.occurredOn} · ` : ''}
                  {entry.description}
                </Text>
              ))}
            </Panel>
          ) : null}
          {assignment.applicantStatement ? (
            <Panel title={t('aid.statement')} description={t('aid.statementHelp')}>
              <Text className="text-base leading-6 text-foreground">
                {assignment.applicantStatement}
              </Text>
            </Panel>
          ) : null}
        </View>
      </WatermarkedMaterial>

      {assignment.criteria.map((criterion) => (
        <Panel key={criterion.ruleId} title={criterion.text}>
          {AID_CRITERION_FINDINGS.map((finding) => (
            <ChoiceRow
              key={finding}
              label={t(`aid.finding.${finding}`)}
              selected={findings[criterion.ruleId] === finding}
              onSelect={() =>
                setFindings((current) => ({ ...current, [criterion.ruleId]: finding }))
              }
            />
          ))}
        </Panel>
      ))}

      <Panel title={t('aid.question')}>
        {AID_POSITIONS.map((candidate) => (
          <ChoiceRow
            key={candidate}
            label={t(`aid.position.${candidate}`)}
            selected={position === candidate}
            onSelect={() => setPosition(candidate)}
          />
        ))}
      </Panel>

      {submit.error ? <ApiStateNotice error={submit.error} /> : null}
      {recuse.error ? <ApiStateNotice error={recuse.error} /> : null}

      <Button
        appearance="solid"
        tone="accent"
        disabled={!complete}
        loading={submit.isPending}
        onPress={handleSubmit}
      >
        {t('aid.submit')}
      </Button>

      {stepping ? (
        <Panel title={t('recuse.reason.title')} description={t('recuse.reassurance')}>
          {RECUSAL_REASONS.map((reason) => (
            <ChoiceRow
              key={reason}
              label={t(`recusalReason.${reason}.label`)}
              description={t(`recusalReason.${reason}.help`)}
              selected={false}
              onSelect={() =>
                recuse.mutate({ assignmentId: assignment.assignmentId, recusal: { reason } })
              }
            />
          ))}
        </Panel>
      ) : (
        <Button appearance="subtle" tone="accent" onPress={() => setStepping(true)}>
          {t('aid.stepBack')}
        </Button>
      )}
    </Screen>
  );
}
