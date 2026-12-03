import { IsString, IsNotEmpty, IsEnum, IsOptional, IsBoolean, Matches } from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OnboardingMode } from '../../../common/enums/onboarding-status.enum';

export class StartOnboardingDto {
  @ApiProperty({ description: 'ID del tenant/cliente interno' })
  @IsString()
  @IsNotEmpty()
  tenantId: string;

  @ApiProperty({ description: 'Config ID del Facebook Login for Business' })
  @IsString()
  @IsNotEmpty()
  configId: string;

  @ApiProperty({ description: 'Código OAuth devuelto por FB.login()' })
  @IsString()
  @IsNotEmpty()
  code: string;

  @ApiProperty({ enum: OnboardingMode, description: 'Modo de onboarding' })
  @IsEnum(OnboardingMode)
  mode: OnboardingMode;

  @ApiPropertyOptional({ description: 'Fuente desde donde se inició el signup' })
  @IsString()
  @IsOptional()
  source?: string = 'embedded_signup';

  @ApiPropertyOptional({ description: 'Si el usuario reconoce el modo coexistencia' })
  @IsBoolean()
  @IsOptional()
  coexistenceAcknowledged?: boolean = false;

  @ApiPropertyOptional({ description: 'Phone Number ID from Embedded Signup session info' })
  @IsString()
  @IsOptional()
  phoneNumberId?: string;

  @ApiPropertyOptional({ description: 'WABA ID from Embedded Signup session info' })
  @IsString()
  @IsOptional()
  wabaId?: string;

  @ApiPropertyOptional({ description: 'Meta Business Portfolio ID from Embedded Signup session info' })
  @IsString()
  @IsOptional()
  businessId?: string;

  /**
   * The number's two-step verification PIN, typed by the owner in the panel
   * for a new or migrated number (not for coexistence). Sent to Meta on
   * `POST /{phone-number-id}/register` and NEVER stored, logged or audited.
   */
  @ApiPropertyOptional({ description: 'PIN de verificación en dos pasos (6 dígitos). No se guarda.' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'twoStepPin must be 6 digits' })
  twoStepPin?: string;
}
