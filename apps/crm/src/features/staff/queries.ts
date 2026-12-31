/** TanStack Query-хуки сотрудников: список, приглашение, роль, деактивация, сброс. */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { Role } from '../../lib/rbac'
import * as staffApi from '../../lib/staff-api'

export const staffKeys = {
  all: ['staff'] as const,
  list: ['staff', 'list'] as const,
}

export function useStaffQuery(enabled = true) {
  return useQuery({
    queryKey: staffKeys.list,
    queryFn: staffApi.listStaff,
    enabled,
    staleTime: 10_000,
    retry: 1,
  })
}

function useStaffInvalidator() {
  const queryClient = useQueryClient()
  return () => {
    void queryClient.invalidateQueries({ queryKey: staffKeys.all })
  }
}

export function useInviteStaffMutation() {
  const invalidate = useStaffInvalidator()
  return useMutation({
    mutationFn: (input: { email: string; role: Role; sendEmail?: boolean }) => staffApi.inviteStaff(input.email, input.role, input.sendEmail ?? true),
    onSuccess: () => invalidate(),
  })
}

export function useChangeStaffRoleMutation() {
  const invalidate = useStaffInvalidator()
  return useMutation({
    mutationFn: (input: { id: string; role: Role }) => staffApi.changeStaffRole(input.id, input.role),
    onSuccess: () => invalidate(),
  })
}

export function useDeactivateStaffMutation() {
  const invalidate = useStaffInvalidator()
  return useMutation({
    mutationFn: (id: string) => staffApi.deactivateStaff(id),
    onSuccess: () => invalidate(),
  })
}

export function useCreateResetLinkMutation() {
  return useMutation({
    mutationFn: (input: { id: string; sendEmail?: boolean }) => staffApi.createPasswordResetLink(input.id, input.sendEmail ?? true),
  })
}
