'use client';

import { useState, useEffect, useCallback } from 'react';
import type { DiagnosisReport } from '@/lib/spark/types';

export interface GraphRefineMeta {
  prunedBytes: number;
  fullBytes: number;
  tableCount: number;
  activeTables: string[];
  savedPercent: number;
  usedFallback: boolean;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  graphRefine?: GraphRefineMeta;
  sparkDiagnosis?: DiagnosisReport;
}

export interface Session {
  id: string;
  title: string;
  currentSkill: string;
  messages: Message[];
  createdAt: number;
}

interface ChatHistoryState {
  sessions: Session[];
  currentSessionId: string | null;
}

const STORAGE_KEY = 'data-ai-copilot:chat-history';

export const useChatHistory = () => {
  const [state, setState] = useState<ChatHistoryState>({
    sessions: [],
    currentSessionId: null,
  });

  const [isLoaded, setIsLoaded] = useState(false);

  useEffect(() => {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      try {
        setState(JSON.parse(stored));
      } catch (e) {
        console.error('Failed to load chat history:', e);
      }
    }
    setIsLoaded(true);
  }, []);

  useEffect(() => {
    if (isLoaded) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    }
  }, [state, isLoaded]);

  const createSession = useCallback((skill: string) => {
    const newSession: Session = {
      id: Date.now().toString(),
      title: `${skill} - ${new Date().toLocaleString()}`,
      currentSkill: skill,
      messages: [],
      createdAt: Date.now(),
    };
    setState((prev) => ({
      ...prev,
      sessions: [newSession, ...prev.sessions],
      currentSessionId: newSession.id,
    }));
    return newSession;
  }, []);

  const deleteSession = useCallback((sessionId: string) => {
    setState((prev) => ({
      ...prev,
      sessions: prev.sessions.filter((s) => s.id !== sessionId),
      currentSessionId:
        prev.currentSessionId === sessionId ? null : prev.currentSessionId,
    }));
  }, []);

  const addMessage = useCallback(
    (sessionId: string, message: Omit<Message, 'id' | 'timestamp'>) => {
      setState((prev) => ({
        ...prev,
        sessions: prev.sessions.map((s) =>
          s.id === sessionId
            ? {
                ...s,
                messages: [
                  ...s.messages,
                  {
                    id: Date.now().toString(),
                    timestamp: Date.now(),
                    ...message,
                  },
                ],
              }
            : s
        ),
      }));
    },
    []
  );

  const setCurrentSessionId = useCallback((sessionId: string | null) => {
    setState((prev) => ({
      ...prev,
      currentSessionId: sessionId,
    }));
  }, []);

  const getCurrentSession = useCallback(() => {
    return state.sessions.find((s) => s.id === state.currentSessionId);
  }, [state]);

  return {
    sessions: state.sessions,
    currentSessionId: state.currentSessionId,
    currentSession: getCurrentSession(),
    createSession,
    deleteSession,
    addMessage,
    setCurrentSessionId,
    isLoaded,
  };
};
