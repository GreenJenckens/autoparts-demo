/** TanStack Query-хуки документов. */

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import * as documentsApi from '../../lib/documents-api'
import type { CreateDocumentInput, DocumentListParams } from '../../lib/documents-api'

export const documentKeys = {
  all: ['documents'] as const,
  templates: ['documents', 'templates'] as const,
  list: (params: DocumentListParams) => ['documents', 'list', params] as const,
}

export function useDocumentTemplatesQuery() {
  return useQuery({
    queryKey: documentKeys.templates,
    queryFn: documentsApi.listDocumentTemplates,
    staleTime: 120_000,
    retry: 1,
  })
}

export function useDocumentsQuery(params: DocumentListParams = {}) {
  return useQuery({
    queryKey: documentKeys.list(params),
    queryFn: () => documentsApi.listDocuments(params),
    staleTime: 10_000,
    retry: 1,
    placeholderData: keepPreviousData,
  })
}

function useDocumentsInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: documentKeys.all })
  }
}

export function useCreateDocumentMutation() {
  const invalidate = useDocumentsInvalidator()
  return useMutation({
    mutationFn: (input: CreateDocumentInput) => documentsApi.createDocument(input),
    onSuccess: () => invalidate(),
  })
}

export function useReprintDocumentMutation() {
  const invalidate = useDocumentsInvalidator()
  return useMutation({
    mutationFn: (id: string) => documentsApi.reprintDocument(id),
    onSuccess: () => invalidate(),
  })
}
