/**
 * The control-case bank (`docs/architecture/control-cases.md`).
 *
 * The one place an answer is shown, to `trust_safety.policy` alone: the API
 * refuses everybody else, and the navigation entry is only a courtesy. Items are
 * immutable, so the screen adds and retires and never edits. Nothing typed here
 * is kept on the device.
 */

import { Button } from '@oxy.so/bloom/button';
import { TextField, TextFieldInput, TextFieldLabel } from '@oxy.so/bloom/text-field';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';

import { ApiStateNotice, LoadingPanel } from '@/components/ApiStateNotice';
import { FilterChips } from '@/components/data/FilterChips';
import { StatusPill } from '@/components/data/StatusPill';
import { Panel, Screen } from '@/components/Screen';
import {
  useConsoleSession,
  useControlItems,
  useCreateControlItem,
  useRetireControlItem,
} from '@/lib/console-api/queries';
import { canManageControls } from '@/lib/console-api/roles';
import { CONTROL_OUTCOMES, type ControlItem, type ControlOutcome } from '@/lib/console-api/types';

export default function ControlCasesScreen() {
  const { t } = useTranslation();
  const session = useConsoleSession();
  const mayManage = canManageControls(session.data?.staffRoles ?? []);
  const items = useControlItems(mayManage);

  return (
    <Screen
      title={t('controlCases.title')}
      subtitle={<Text className="text-xs text-muted-foreground">{t('controlCases.subtitle')}</Text>}
    >
      {session.data && !mayManage ? <Panel description={t('controlCases.forbidden')} /> : null}
      {mayManage ? <CreateControlForm /> : null}
      {mayManage && items.isPending ? <LoadingPanel count={2} /> : null}
      {items.error ? <ApiStateNotice error={items.error} /> : null}
      {items.data?.length === 0 ? (
        <Panel title={t('controlCases.empty')} description={t('controlCases.emptyBody')} />
      ) : null}
      {items.data?.map((item) => (
        <ControlRow key={item.itemId} item={item} />
      ))}
    </Screen>
  );
}

function ControlRow({ item }: { item: ControlItem }) {
  const { t } = useTranslation();
  const retire = useRetireControlItem();
  return (
    <Panel
      title={`${item.language} · ${item.allegationCode} · ${t(`controlCases.${item.expectedOutcome}`)}`}
      description={item.material}
    >
      <View className="gap-2">
        {item.context === null ? null : (
          <Text className="text-sm leading-5 text-muted-foreground">{item.context}</Text>
        )}
        <Text className="text-xs text-muted-foreground">
          {t('controlCases.usage', {
            issued: item.issued,
            graded: item.graded,
            correct: item.correct,
          })}
        </Text>
        <View className="flex-row items-center justify-between">
          <StatusPill
            label={t(`controlCases.${item.status}`)}
            tone={item.status === 'active' ? 'positive' : 'neutral'}
          />
          {item.status === 'active' ? (
            <Button
              appearance="outline"
              tone="neutral"
              size="sm"
              loading={retire.isPending}
              disabled={retire.isPending}
              onPress={() => retire.mutate(item.itemId)}
            >
              {t('controlCases.retire')}
            </Button>
          ) : null}
        </View>
        {retire.error ? <ApiStateNotice error={retire.error} /> : null}
      </View>
    </Panel>
  );
}

function CreateControlForm() {
  const { t } = useTranslation();
  const create = useCreateControlItem();
  const [language, setLanguage] = useState('');
  const [allegationCode, setAllegationCode] = useState('');
  const [material, setMaterial] = useState('');
  const [context, setContext] = useState('');
  const [expectedOutcome, setExpectedOutcome] = useState<ControlOutcome>('violation');

  const complete = [language, allegationCode, material].every((value) => value.trim() !== '');

  const submit = () => {
    create.mutate(
      {
        language: language.trim(),
        allegationCode: allegationCode.trim(),
        material: material.trim(),
        ...(context.trim() === '' ? {} : { context: context.trim() }),
        expectedOutcome,
      },
      {
        onSuccess: () => {
          setMaterial('');
          setContext('');
        },
      },
    );
  };

  const field = (label: string, value: string, onChange: (next: string) => void) => (
    <View className="gap-1">
      <TextFieldLabel>{label}</TextFieldLabel>
      <TextField>
        <TextFieldInput value={value} onChangeText={onChange} label={label} />
      </TextField>
    </View>
  );

  return (
    <Panel description={t('controlCases.warning')}>
      <View className="gap-3">
        {field(t('controlCases.language'), language, setLanguage)}
        {field(t('controlCases.code'), allegationCode, setAllegationCode)}
        {field(t('controlCases.material'), material, setMaterial)}
        {field(t('controlCases.context'), context, setContext)}
        <FilterChips
          label={t('controlCases.expected')}
          selected={expectedOutcome}
          onSelect={(value) => {
            const next = CONTROL_OUTCOMES.find((candidate) => candidate === value);
            if (next !== undefined) setExpectedOutcome(next);
          }}
          options={CONTROL_OUTCOMES.map((value) => ({
            value,
            label: t(`controlCases.${value}`),
          }))}
        />
        {create.error ? <ApiStateNotice error={create.error} /> : null}
        <View className="flex-row justify-end">
          <Button
            size="sm"
            appearance="solid"
            tone="accent"
            disabled={!complete || create.isPending}
            loading={create.isPending}
            onPress={submit}
          >
            {t('controlCases.create')}
          </Button>
        </View>
      </View>
    </Panel>
  );
}
