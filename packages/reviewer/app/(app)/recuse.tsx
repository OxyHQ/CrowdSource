import { EmptyState } from '@/components/EmptyState';
/**
 * Recusal (PLAN §4.1, §13.7).
 *
 * A reviewer may hand a case back for a conflict, a language they do not really
 * read, material they do not want to look at today, or context they do not have.
 * None of it counts against them, and this screen is written to say so rather
 * than to test their resolve: one reason, an optional note, one button. No
 * confirmation dialog, no warning about consequences, no "are you sure".
 *
 * The reason IS required, but only because the sortition service needs to know
 * whether to redraw for language, for conflict or for exposure. The free-text
 * note is never required — nobody has to explain themselves to leave.
 */

import { Button } from '@oxy.so/bloom/button';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, TextInput } from 'react-native';

import { ApiStateNotice } from '@/components/ApiStateNotice';
import { ChoiceRow } from '@/components/ChoiceRow';
import { Panel, Screen } from '@/components/Screen';
import { useActiveAssignment } from '@/lib/reviewer-api/active-assignment';
import { useRecuseFromAssignment } from '@/lib/reviewer-api/queries';
import { RECUSAL_REASONS, type RecusalReason } from '@crowdsource.you/contracts';

/**
 * §4.1's four reasons, from the contract.
 *
 * The app used to offer a fifth, `unavailable`, which `RecusalSubmissionSchema`
 * has never accepted — a reviewer choosing it got a `400`. Wanting to stop for now
 * is a different action anyway, and it has its own: the wellbeing screen's
 * availability switch takes them out of every draw without spending an assignment.
 */

export default function RecuseScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const assignment = useActiveAssignment();
  const recuse = useRecuseFromAssignment();
  const [reason, setReason] = useState<RecusalReason | null>(null);
  const [notes, setNotes] = useState('');

  // Stepping back clears the assignment, so without this the screen would fall
  // through to "no case is open" — which reads like the request was lost. Read
  // from the mutation rather than a separate flag: a per-call `onSuccess` is
  // dropped if the calling component unmounts, and `isSuccess` never is.
  if (recuse.isSuccess) {
    return (
      <Screen title={t('recuse.title')}>
        <Panel title={t('recuse.done.title')} description={t('recuse.done.body')}>
          <Button appearance="solid" tone="accent" onPress={() => router.replace('/')}>
            {t('recuse.done.action')}
          </Button>
        </Panel>
      </Screen>
    );
  }

  if (!assignment) {
    return (
      <Screen title={t('recuse.title')}>
        <Panel>
          <EmptyState
            art="assignments"
            title={t('review.noCase.title')}
            description={t('review.noCase.body')}
            action={
              <Button appearance="outline" tone="neutral" onPress={() => router.replace('/')}>
                {t('review.noCase.action')}
              </Button>
            }
          />
        </Panel>
      </Screen>
    );
  }

  const handleRecuse = () => {
    if (reason === null) {
      return;
    }
    const trimmed = notes.trim();
    recuse.mutate({
      assignmentId: assignment.assignmentId,
      recusal: { reason, ...(trimmed ? { notes: trimmed } : {}) },
    });
  };

  return (
    <Screen title={t('recuse.title')}>
      <Text className="text-base leading-6 text-muted-foreground">{t('recuse.subtitle')}</Text>

      <Panel description={t('recuse.reassurance')} />

      <Panel title={t('recuse.reason.title')} description={t('recuse.reason.help')}>
        {RECUSAL_REASONS.map((candidate) => (
          <ChoiceRow
            key={candidate}
            label={t(`recusalReason.${candidate}.label`)}
            description={t(`recusalReason.${candidate}.help`)}
            selected={reason === candidate}
            onSelect={() => setReason(candidate)}
          />
        ))}
      </Panel>

      <Panel title={t('recuse.notes.title')} description={t('recuse.notes.help')}>
        <TextInput
          className="min-h-[80px] rounded-md border border-border bg-background p-3 text-base text-foreground"
          multiline
          value={notes}
          onChangeText={setNotes}
          placeholder={t('recuse.notes.placeholder')}
          accessibilityLabel={t('recuse.notes.title')}
        />
      </Panel>

      {recuse.error ? <ApiStateNotice error={recuse.error} /> : null}

      <Button
        onPress={handleRecuse}
        disabled={reason === null}
        appearance="solid"
        tone="accent"
        loading={recuse.isPending}
      >
        {t('recuse.action')}
      </Button>
      <Button appearance="subtle" tone="accent" onPress={() => router.back()}>
        {t('recuse.cancel')}
      </Button>
    </Screen>
  );
}
