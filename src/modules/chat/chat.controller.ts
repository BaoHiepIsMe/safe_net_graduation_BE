import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthUser } from '../../common/decorators/current-user.decorator';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import {
  ApiStandardErrors,
  successSchema,
} from '../../common/swagger/api-docs';
import { RestrictedFeature } from '../restrictions/restricted-feature.guard';
import { ChatService } from './chat.service';
import {
  addGroupMemberSchema,
  chatListQuerySchema,
  chatSearchFilters,
  chatSearchQuerySchema,
  chatSharedTypes,
  conversationPreferenceSchema,
  messageHistoryQuerySchema,
  conversationMemberParamSchema,
  conversationParamSchema,
  createAttachmentSchema,
  createDirectSchema,
  createGroupSchema,
  familyParamSchema,
  markReadSchema,
  editMessageSchema,
  forwardMessageSchema,
  messageParamSchema,
  reactionSchema,
  renameGroupSchema,
  sendMessageSchema,
  pinMessageParamSchema,
  startLocationShareSchema,
} from './dto/chat.dto';
import type {
  AddGroupMemberDto,
  ChatListQueryDto,
  ChatSearchQueryDto,
  ConversationPreferenceDto,
  MessageHistoryQueryDto,
  ConversationMemberParam,
  ConversationParam,
  CreateAttachmentDto,
  CreateDirectDto,
  CreateGroupDto,
  FamilyParam,
  MarkReadDto,
  MessageParam,
  ReactionDto,
  SendMessageDto,
} from './dto/chat.dto';
import {
  addMemberBodySchema,
  conversationPageSuccessSchema,
  conversationSuccessSchema,
  directBodySchema,
  directConversationSuccessSchema,
  groupBodySchema,
  memberListSuccessSchema,
  messagePageSuccessSchema,
  messageBodySchema,
  messageSuccessSchema,
  readCursorSuccessSchema,
  readBodySchema,
  unreadCountSuccessSchema,
} from './chat.swagger';

@ApiBearerAuth('JWT-auth')
@ApiTags('Chat')
@Controller('families/:familyId/conversations')
export class FamilyConversationsController {
  constructor(private readonly service: ChatService) {}

  @Post('direct')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Get or create a unique direct family conversation',
  })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: directBodySchema })
  @ApiResponse({
    status: 200,
    description: 'Existing or newly created conversation',
    schema: directConversationSuccessSchema,
  })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  direct(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyParamSchema)) params: FamilyParam,
    @Body(new ZodValidationPipe(createDirectSchema)) dto: CreateDirectDto,
  ) {
    return this.service.createDirect(
      user.id,
      params.familyId,
      dto.targetMemberId,
    );
  }

  @Post('group')
  @ApiOperation({ summary: 'Create a manager-owned family group conversation' })
  @ApiParam({ name: 'familyId', format: 'uuid' })
  @ApiBody({ schema: groupBodySchema })
  @ApiResponse({
    status: 201,
    description: 'Group created',
    schema: conversationSuccessSchema,
  })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  group(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(familyParamSchema)) params: FamilyParam,
    @Body(new ZodValidationPipe(createGroupSchema)) dto: CreateGroupDto,
  ) {
    return this.service.createGroup(user.id, params.familyId, dto);
  }
}

@ApiBearerAuth('JWT-auth')
@ApiTags('Chat')
@Controller('conversations')
export class ConversationsController {
  constructor(private readonly service: ChatService) {}

  @Get()
  @ApiOperation({ summary: 'List currently authorized conversations' })
  @ApiQuery({ name: 'limit', required: false, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiStandardErrors(400, 401, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Bounded conversation page',
    schema: conversationPageSuccessSchema,
  })
  list(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(chatListQuerySchema)) query: ChatListQueryDto,
  ) {
    return this.service.list(user.id, query);
  }

  @Get(':conversationId')
  @ApiOperation({ summary: 'Get an authorized conversation' })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Authorized conversation detail',
    schema: conversationSuccessSchema,
  })
  detail(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    return this.service.detail(user.id, p.conversationId);
  }

  @Patch(':conversationId/title')
  @ApiOperation({
    summary: 'Rename a group as a manager and current participant',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['title'],
      properties: { title: { type: 'string', minLength: 1, maxLength: 100 } },
    },
  })
  @ApiResponse({ status: 200, schema: conversationSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  rename(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(renameGroupSchema)) dto: { title: string },
  ) {
    return this.service.renameGroup(user.id, p.conversationId, dto.title);
  }

  @Delete(':conversationId/membership')
  @HttpCode(204)
  @ApiOperation({ summary: 'Leave a group as the signed-in participant' })
  @ApiResponse({ status: 204, description: 'Left the group' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  async leave(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    await this.service.leaveGroup(user.id, p.conversationId);
  }

  @Delete(':conversationId/history')
  @ApiOperation({
    summary: 'Clear conversation history for the current account',
  })
  @ApiResponse({
    status: 200,
    schema: successSchema({
      type: 'object',
      required: ['historyClearedAt'],
      properties: { historyClearedAt: { type: 'string', format: 'date-time' } },
    }),
  })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  clearHistory(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    return this.service.clearHistory(user.id, p.conversationId);
  }

  @Patch(':conversationId/preferences')
  @ApiOperation({
    summary: 'Set personal conversation pins, mute or hidden state',
  })
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        pinned: { type: 'boolean' },
        hidden: { type: 'boolean' },
        mute: {
          type: 'string',
          enum: ['off', 'hour', 'eightHours', 'day', 'forever'],
        },
      },
    },
  })
  @ApiResponse({ status: 200, schema: conversationSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  preferences(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(conversationPreferenceSchema))
    dto: ConversationPreferenceDto,
  ) {
    return this.service.updatePreferences(user.id, p.conversationId, dto);
  }

  @Get(':conversationId/pins')
  @ApiOperation({ summary: 'List up to three visible pinned messages' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  pins(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    return this.service.pinnedMessages(user.id, p.conversationId);
  }

  @Put(':conversationId/pins/:messageId')
  @ApiOperation({
    summary: 'Pin a visible message, up to three per conversation',
  })
  @ApiStandardErrors(400, 401, 403, 404, 409, 429, 500)
  pin(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(pinMessageParamSchema))
    p: ConversationParam & MessageParam,
  ) {
    return this.service.pinMessage(
      user.id,
      p.conversationId,
      p.messageId,
      true,
    );
  }

  @Delete(':conversationId/pins/:messageId')
  @ApiOperation({ summary: 'Remove a shared message pin' })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  unpin(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(pinMessageParamSchema))
    p: ConversationParam & MessageParam,
  ) {
    return this.service.pinMessage(
      user.id,
      p.conversationId,
      p.messageId,
      false,
    );
  }

  @Post(':conversationId/location-shares')
  @HttpCode(200)
  @ApiOperation({ summary: 'Share the sender’s live location for one hour' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['clientMessageId'],
      properties: { clientMessageId: { type: 'string', format: 'uuid' } },
    },
  })
  @ApiResponse({ status: 200, schema: messageSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500)
  startLocationShare(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(startLocationShareSchema))
    dto: { clientMessageId: string },
  ) {
    return this.service.startLocationShare(
      user.id,
      p.conversationId,
      dto.clientMessageId,
    );
  }

  @Get(':conversationId/members')
  @ApiOperation({ summary: 'List current authorized conversation members' })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Current conversation members',
    schema: memberListSuccessSchema,
  })
  members(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    return this.service.members(user.id, p.conversationId);
  }

  @Post(':conversationId/members')
  @ApiOperation({
    summary: 'Add a current family member to a group (manager only)',
  })
  @ApiBody({ schema: addMemberBodySchema })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  @ApiResponse({
    status: 201,
    description: 'Member added',
    schema: memberListSuccessSchema,
  })
  addMember(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(addGroupMemberSchema)) dto: AddGroupMemberDto,
  ) {
    return this.service.addMember(user.id, p.conversationId, dto.memberId);
  }

  @Delete(':conversationId/members/:memberId')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Remove a group member (current family manager only)',
  })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiParam({ name: 'memberId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  @ApiResponse({ status: 204, description: 'Member removed' })
  async removeMember(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationMemberParamSchema))
    p: ConversationMemberParam,
  ) {
    await this.service.removeMember(user.id, p.conversationId, p.memberId);
  }

  @RestrictedFeature('chat_send')
  @Post(':conversationId/attachments')
  @ApiOperation({
    summary: 'Issue a signed upload URL for a private chat image or audio file',
  })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  @ApiResponse({
    status: 201,
    description: 'Signed upload URL and target storage path',
  })
  createAttachment(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(createAttachmentSchema))
    dto: CreateAttachmentDto,
  ) {
    return this.service.createAttachment(user.id, p.conversationId, dto);
  }

  @RestrictedFeature('chat_send')
  @Post(':conversationId/messages')
  @ApiOperation({
    summary: 'Persist one idempotent text message, then deliver it',
  })
  @ApiBody({ schema: messageBodySchema })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 403, 404, 409, 422, 429, 500)
  @ApiResponse({
    status: 201,
    description: 'Persisted text message',
    schema: messageSuccessSchema,
  })
  send(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(sendMessageSchema)) dto: SendMessageDto,
  ) {
    return this.service.send(user.id, p.conversationId, dto);
  }

  @Get(':conversationId/messages')
  @ApiOperation({ summary: 'List bounded authorized text message history' })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiQuery({ name: 'limit', required: false, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({
    name: 'after',
    required: false,
    format: 'uuid',
    description:
      'Only messages newer than this one (sync after reconnect). Not with cursor.',
  })
  @ApiQuery({
    name: 'type',
    required: false,
    enum: chatSharedTypes,
    description:
      'Only shared items of this kind; the first page also returns pagination.total.',
  })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Bounded authorized message page',
    schema: messagePageSuccessSchema,
  })
  history(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Query(new ZodValidationPipe(messageHistoryQuerySchema))
    q: MessageHistoryQueryDto,
  ) {
    return this.service.history(user.id, p.conversationId, q);
  }

  @Patch(':conversationId/read')
  @ApiOperation({
    summary: 'Advance the authenticated member read cursor monotonically',
  })
  @ApiBody({ schema: readBodySchema })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 409, 422, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Current monotonic read cursor',
    schema: readCursorSuccessSchema,
  })
  read(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
    @Body(new ZodValidationPipe(markReadSchema)) dto: MarkReadDto,
  ) {
    return this.service.markRead(
      user.id,
      p.conversationId,
      dto.lastReadMessageId,
    );
  }

  @Get(':conversationId/unread-count')
  @ApiOperation({ summary: 'Get unread count without per-message receipts' })
  @ApiParam({ name: 'conversationId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  @ApiResponse({
    status: 200,
    description: 'Conversation unread count',
    schema: unreadCountSuccessSchema,
  })
  unread(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(conversationParamSchema)) p: ConversationParam,
  ) {
    return this.service.unreadCount(user.id, p.conversationId);
  }
}

@ApiBearerAuth('JWT-auth')
@ApiTags('Chat')
@Controller('messages')
export class MessagesController {
  constructor(private readonly service: ChatService) {}

  @Get('search')
  @ApiOperation({
    summary: 'Search visible history across current conversations, or in one',
    description:
      'With conversationId, the first page also returns pagination.total.',
  })
  @ApiQuery({
    name: 'query',
    required: false,
    minLength: 1,
    maxLength: 150,
    description:
      'Optional only with conversationId and filter=pinned or since.',
  })
  @ApiQuery({ name: 'conversationId', required: false, format: 'uuid' })
  @ApiQuery({ name: 'filter', required: false, enum: chatSearchFilters })
  @ApiQuery({ name: 'since', required: false, format: 'date-time' })
  @ApiQuery({ name: 'until', required: false, format: 'date-time' })
  @ApiQuery({ name: 'limit', required: false, minimum: 1, maximum: 100 })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiStandardErrors(400, 401, 429, 500)
  search(
    @CurrentUser() user: AuthUser,
    @Query(new ZodValidationPipe(chatSearchQuerySchema))
    query: ChatSearchQueryDto,
  ) {
    return this.service.search(user.id, query);
  }

  @RestrictedFeature('chat_send')
  @Patch(':messageId')
  @ApiOperation({ summary: 'Edit a text message sent by the signed-in user' })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string', minLength: 1, maxLength: 4000 },
      },
    },
  })
  @ApiResponse({ status: 200, schema: messageSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 404, 422, 429, 500)
  edit(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
    @Body(new ZodValidationPipe(editMessageSchema)) dto: { content: string },
  ) {
    return this.service.editText(user.id, p.messageId, dto.content);
  }

  @RestrictedFeature('chat_send')
  @Post(':messageId/forward')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Forward an accessible text, image or audio message to an accessible conversation',
  })
  @ApiBody({
    schema: {
      type: 'object',
      required: ['conversationId', 'clientMessageId'],
      properties: {
        conversationId: { type: 'string', format: 'uuid' },
        clientMessageId: { type: 'string', format: 'uuid' },
      },
    },
  })
  @ApiResponse({ status: 200, schema: messageSuccessSchema })
  @ApiStandardErrors(400, 401, 403, 409, 422, 429, 500)
  forward(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
    @Body(new ZodValidationPipe(forwardMessageSchema))
    dto: { conversationId: string; clientMessageId: string },
  ) {
    return this.service.forwardMessage(
      user.id,
      p.messageId,
      dto.conversationId,
      dto.clientMessageId,
    );
  }

  @Get(':messageId/location-share')
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({
    summary: 'Read an active live location share as an authorized viewer',
  })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  currentLocationShare(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
  ) {
    return this.service.currentLocationShare(user.id, p.messageId);
  }

  @Delete(':messageId/location-share')
  @ApiOperation({ summary: 'Stop a live location share as its sender' })
  @ApiResponse({ status: 200, schema: messageSuccessSchema })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  stopLocationShare(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
  ) {
    return this.service.stopLocationShare(user.id, p.messageId);
  }

  @Put(':messageId/reaction')
  @ApiOperation({ summary: 'Add or change a reaction emoji on a message' })
  @ApiParam({ name: 'messageId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 422, 429, 500)
  @ApiResponse({ status: 200, description: 'Reaction updated' })
  setReaction(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
    @Body(new ZodValidationPipe(reactionSchema)) dto: ReactionDto,
  ) {
    return this.service.setReaction(user.id, p.messageId, dto.emoji);
  }

  @Delete(':messageId/reaction')
  @HttpCode(204)
  @ApiOperation({
    summary: 'Remove the authenticated user reaction on a message',
  })
  @ApiParam({ name: 'messageId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  @ApiResponse({ status: 204, description: 'Reaction removed' })
  async removeReaction(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
  ) {
    await this.service.removeReaction(user.id, p.messageId);
  }

  @Delete(':messageId/for-me')
  @ApiOperation({ summary: 'Hide one message for the current account' })
  @ApiResponse({
    status: 200,
    schema: successSchema({
      type: 'object',
      required: ['conversationId', 'messageId', 'hiddenMessageVersion'],
      properties: {
        conversationId: { type: 'string', format: 'uuid' },
        messageId: { type: 'string', format: 'uuid' },
        hiddenMessageVersion: { type: 'integer', minimum: 1 },
      },
    }),
  })
  @ApiStandardErrors(400, 401, 404, 429, 500)
  hideForSelf(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
  ) {
    return this.service.hideMessageForSelf(user.id, p.messageId);
  }

  @Delete(':messageId')
  @ApiOperation({ summary: 'Unsend a message sent by the authenticated user' })
  @ApiParam({ name: 'messageId', format: 'uuid' })
  @ApiStandardErrors(400, 401, 403, 404, 429, 500)
  @ApiResponse({ status: 200, description: 'Message unsent' })
  unsend(
    @CurrentUser() user: AuthUser,
    @Param(new ZodValidationPipe(messageParamSchema)) p: MessageParam,
  ) {
    return this.service.unsendMessage(user.id, p.messageId);
  }
}
