import { createContext } from 'react';
import type { QuestionRequest } from '../types';
import type { QuestionAnswerHandler } from '../hooks/useQuestionMutation';

export type InlineQuestionBinding = {
  request: QuestionRequest;
  followups: QuestionRequest[];
  hostLabel: string;
  onAnswer: QuestionAnswerHandler;
  onMutationSuccess?: (action: 'answer' | 'context' | 'withdraw', key: string) => void;
  openInShelf: () => void;
};

/** Resolve a receipt against live Questions available in this chat column. */
export const QuestionLinkContext = createContext<((id: string) => InlineQuestionBinding | undefined) | null>(null);
