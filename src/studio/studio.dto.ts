import {
  IsInt,
  IsString,
  IsIn,
  Matches,
  MaxLength,
  IsDateString,
  Min,
  Max,
  IsUrl,
  IsOptional,
  IsArray,
  ArrayUnique,
  ArrayMaxSize,
  ArrayMinSize,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { applyDecorators } from '@nestjs/common';
import { permissions } from './access';
const line = (n: number) =>
  applyDecorators(IsString(), Matches(/\S/), MaxLength(n));
const day = () =>
  applyDecorators(
    IsDateString({ strict: true }),
    Matches(/^\d{4}-\d{2}-\d{2}$/),
  );
const url = () =>
  applyDecorators(
    IsString(),
    MaxLength(2048),
    IsUrl({
      protocols: ['https'],
      require_protocol: true,
      disallow_auth: true,
    }),
  );
export class GrantDto {
  @IsArray() @ArrayUnique() @IsIn(permissions, { each: true }) scopes: string[];
}
export class ProjectDto {
  @IsInt() @Min(1) clientId: number;
  @line(120) title: string;
  @line(1800) brief: string;
  @day() due: string;
  @url() preview: string;
}
export class VersionDto {
  @IsInt() @Min(1) version: number;
}
export class FileDto extends VersionDto {
  @url() url: string;
}
export class CommentDto extends VersionDto {
  @IsInt() @Min(0) @Max(86400) second: number;
  @line(1800) message: string;
}
export const channels = [
  'Dropshipping',
  'Plugins',
  'Presets e LUTs',
  'Cursos',
  'Marketing',
  'Edição e VFX',
  'Websites',
  'Outros',
];
export class SaleDto {
  @line(125) reference: string;
  @line(140) label: string;
  @IsIn(channels) channel: string;
  @IsIn(['BRL', 'USD', 'EUR']) currency: string;
  @day() soldAt: string;
  @IsInt() @Min(0) @Max(2000000000) amount: number;
  @IsInt() @Min(0) @Max(2000000000) cost: number;
  @IsOptional() @IsInt() @Min(1) clientId?: number;
}
export class SalesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => SaleDto)
  sales: SaleDto[];
}
export class EntryDto {
  @IsIn(['video', 'site', 'imovel', 'preset', 'lut', 'plugin', 'course'])
  kind: string;
  @line(105) title: string;
  @line(1200) description: string;
  @url() cover: string;
  @url() url: string;
}
export class SelectionDto {
  @IsArray()
  @ArrayMaxSize(3)
  @ArrayUnique()
  @Matches(/^[\w-]{1,90}$/, { each: true })
  featured: string[];
}
